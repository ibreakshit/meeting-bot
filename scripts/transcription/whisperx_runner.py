"""Small host adapter around the installed WhisperX fork. No engine internals."""
import argparse
import contextlib
import logging
import re
import copy
import json
import os
import sys
import time
import warnings
from collections import defaultdict
from pathlib import Path


MEET_TALKING_INTERVAL_PADDING_SECONDS = 0.25


class AlignmentUnavailableError(RuntimeError):
    """Cached language alignment cannot run; original ASR remains usable."""


@contextlib.contextmanager
def retained_warnings():
    retained = []
    class Capture:
        def __init__(self, stream):
            self.stream = stream
            self.pending = ''
        def write(self, text):
            self.stream.write(text)
            self.pending = (self.pending + text)[-65536:]
            while '\n' in self.pending:
                line, self.pending = self.pending.split('\n', 1)
                if re.search(r'GPU FALLBACK WARNING|CPU.*fallback|using.*CPU backend', line, re.I):
                    if line not in retained:
                        retained.append(line[:2048])
            return len(text)
        def flush(self):
            self.stream.flush()
    class LogCapture(logging.Handler):
        def emit(self, record):
            message = record.getMessage()
            if re.search(r'GPU FALLBACK WARNING|CPU.*fallback|using.*CPU backend', message, re.I) and message not in retained:
                retained.append(message[:2048])
    logger = logging.getLogger()
    handler = LogCapture()
    logger.addHandler(handler)
    try:
        with warnings.catch_warnings(record=True) as captured, contextlib.redirect_stdout(Capture(sys.stdout)), contextlib.redirect_stderr(Capture(sys.stderr)):
            warnings.simplefilter('always')
            yield retained
        retained.extend(str(item.message) for item in captured)
    finally:
        logger.removeHandler(handler)


def save_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False), encoding='utf-8')


def display_segments(result):
    return [{**segment, 'id': f'segment-{index:06d}', 'words': segment.get('words', [])}
            for index, segment in enumerate(result['segments'])]


def grouped_intervals(records, label_key):
    groups = defaultdict(list)
    for record in sorted(records, key=lambda item: item['start']):
        intervals = groups[record[label_key]]
        start, end = record['start'], record['end']
        if intervals and start <= intervals[-1][1]:
            intervals[-1] = (intervals[-1][0], max(end, intervals[-1][1]))
        else:
            intervals.append((start, end))
    return groups


def overlap_seconds(first, second):
    left = right = 0
    overlap = 0
    while left < len(first) and right < len(second):
        a, b = first[left], second[right]
        overlap += max(0, min(a[1], b[1]) - max(a[0], b[0]))
        if a[1] <= b[1]:
            left += 1
        else:
            right += 1
    return overlap


def map_speakers(diarization, observed):
    # Give Meet's talking indicator time to catch up before measuring overlap.
    padded = [
        {'name': interval['name'],
         'start': max(0, interval['start'] - MEET_TALKING_INTERVAL_PADDING_SECONDS),
         'end': interval['end'] + MEET_TALKING_INTERVAL_PADDING_SECONDS}
        for interval in observed
    ]
    participants = grouped_intervals(padded, 'name')
    matches_by_name = defaultdict(list)
    for speaker, turns in grouped_intervals(diarization, 'speaker').items():
        duration = sum(end - start for start, end in turns)
        overlaps = {name: overlap_seconds(turns, intervals) for name, intervals in participants.items()}
        if duration <= 0 or not overlaps:
            continue
        name = max(overlaps, key=overlaps.get)
        support = overlaps[name]
        # Require a majority of both diarized speech and observed overlap, including overlap with other names.
        if support >= 0.6 * duration and support >= 0.6 * sum(overlaps.values()):
            matches_by_name[name].append((support, speaker, support / duration))

    mapping = {}
    for name, matches in matches_by_name.items():
        ranked = sorted(matches, key=lambda match: (-match[0], match[1]))
        for rank, (_, speaker, confidence) in enumerate(ranked, 1):
            mapping[speaker] = {
                'name': f'{name} {rank}' if len(matches) > 1 else name,
                'confidence': round(confidence, 4),
            }
    return mapping


def named_result(result, mapping, format_for_download=False):
    def annotate(item):
        labels = item.get('speaker', '').split(' / ')
        if not any(label in mapping for label in labels):
            return item
        names = [mapping[label]['name'] if label in mapping else label for label in labels]
        if format_for_download:
            return {**item, 'speaker': ' / '.join(
                f'{name} ({label})' if label in mapping else label for name, label in zip(names, labels))}
        return {**item, 'speakerName': ' / '.join(names)}

    if not mapping:
        return result
    named = {**result, 'segments': [
        {**annotate(segment), **({'words': [annotate(word) for word in segment['words']]} if 'words' in segment else {})}
        for segment in result['segments']]}
    if 'word_segments' in result:
        named['word_segments'] = [annotate(word) for word in result['word_segments']]
    return named


def relabel_transcript(native, display, intervals, context, timeline, output, write):
    mapping = map_speakers(intervals, timeline['intervals'])
    before = {label: item['name'] for label, item in context['speakerMapping'].items()}
    after = {label: item['name'] for label, item in mapping.items()}
    if before == after:
        return {'status': 'unchanged', 'before': before, 'after': after}
    if any(after.get(label) != name for label, name in before.items()):
        return {'status': 'regression', 'before': before, 'after': after}

    save_json(output / 'transcript.json', named_result(native, mapping))
    save_json(output / 'display.json', named_result(display, mapping))
    save_json(output / 'diarization.json', intervals)
    save_json(output / 'meeting-context.json', {**context, 'speakerMapping': mapping})
    write(named_result(native, mapping, format_for_download=True), output)
    return {'status': 'changed', 'before': before, 'after': after, 'language': native['language']}


def write_transcript(result, directory):
    from whisperx.utils import get_writer
    options = {'max_line_width': None, 'max_line_count': None, 'highlight_words': False}
    get_writer('txt', str(directory))(result, 'transcript.wav', options)
    # The subtitle writers skip empty word lists. An untimed cue payload
    # uses the segment's timestamps without adding a word to the transcript.
    subtitles = {**result, 'segments': [
        {**segment, 'words': [{'word': segment['text']}]} if segment.get('words') == [] and segment['text'].strip()
        else segment for segment in result['segments']
    ]}
    for format_name in ('srt', 'vtt'):
        get_writer(format_name, str(directory))(subtitles, 'transcript.wav', options)


def report_step(step):
    print(f'MEETBOT_STEP {step}', flush=True)


def transcribe(audio_path, output_directory, engine, context=None):
    output = Path(output_directory)
    output.mkdir(parents=True, exist_ok=True, mode=0o700)
    started = time.monotonic()
    with retained_warnings() as retained:
        hint = (context or {}).get('hint', {}).get('text', '')
        result = engine.transcribe(audio_path, initial_prompt=hint) if hint else engine.transcribe(audio_path)
        report_step('alignment')
        try:
            result = engine.align(result, audio_path, fallback_warnings=retained)
        except AlignmentUnavailableError as error:
            retained.append(str(error))
        report_step('diarization')
        intervals = engine.diarize(audio_path) if result['segments'] else []
        report_step('speaker assignment')
        result = engine.assign(intervals, result) if intervals else result
        mapping = map_speakers(intervals, (context or {}).get('timeline', {}).get('intervals', []))
        result = named_result(result, mapping)
        report_step('assembly')
        save_json(output / 'diarization.json', intervals)
        save_json(output / 'transcript.json', result)
        save_json(output / 'display.json', {'language': result['language'], 'segments': display_segments(result)})
        engine.write(named_result(result, mapping, format_for_download=True), output)
        if context is not None:
            save_json(output / 'meeting-context.json', {'hint': context['hint'], 'speakerMapping': mapping})
    for message in retained:
        print(message, file=sys.stderr)
    save_json(output / 'result.json', {'language': result['language'], 'warnings': retained,
              'durationSeconds': time.monotonic() - started, 'deviceRequested': 'vulkan'})


def realign(audio_path, segments_path, diarization_path, output_directory, engine, speaker_mapping=None):
    started = time.monotonic()
    source = json.loads(Path(segments_path).read_text())
    intervals = json.loads(Path(diarization_path).read_text())
    output = Path(output_directory)
    output.mkdir(parents=True, exist_ok=True, mode=0o700)
    native = {'language': source['language'], 'segments': [], 'word_segments': []}
    display = []
    with retained_warnings() as retained:
        for segment in source['segments']:
            if 'start' not in segment or 'end' not in segment:
                raise ValueError('Corrected segment has no original audio window')
            aligned = engine.align({'language': source['language'], 'segments': [
                {key: segment[key] for key in ('text', 'start', 'end')}]}, audio_path)
            assigned = engine.assign(intervals, aligned) if intervals else aligned
            words = []
            for item in assigned['segments']:
                native['segments'].append(item)
                words.extend(item.get('words', []))
            for word in words:
                for key in ('start', 'end'):
                    # Native word times are rounded to centiseconds while ASR
                    # windows retain milliseconds. Preserve those real timings.
                    if key in word and not (word[key] >= 0 and segment['start'] - 0.01 <= word[key] <= segment['end'] + 0.01):
                        raise ValueError('Aligned word outside source audio window')
            native['word_segments'].extend(words)
            # Keep canonical text/ranges while reporting freshly assigned speakers.
            # Multiple labels explicitly represent a boundary within this window.
            speakers = list(dict.fromkeys(word['speaker'] for word in words if word.get('speaker')))
            if not speakers:
                speakers = list(dict.fromkeys(item['speaker'] for item in assigned['segments'] if item.get('speaker')))
            canonical = {key: value for key, value in segment.items() if key not in ('speaker', 'speakerName')}
            if speakers:
                canonical['speaker'] = ' / '.join(speakers)
            display.append({**canonical, 'words': words})
        mapping = speaker_mapping or {}
        save_json(output / 'transcript.json', named_result(native, mapping))
        save_json(output / 'display.json', named_result({**source, 'segments': display}, mapping))
        save_json(output / 'diarization.json', intervals)
        engine.write(named_result(native, mapping, format_for_download=True), output)
    save_json(output / 'result.json', {'language': source['language'],
              'warnings': retained, 'durationSeconds': time.monotonic() - started, 'deviceRequested': 'vulkan'})


class WhisperXEngine:
    def __init__(self):
        from whisperx.audio import load_audio
        from whisperx.asr import load_model
        from whisperx.alignment import align, load_align_model
        from whisperx.diarize import DiarizationPipeline, assign_word_speakers
        self.load_audio = load_audio
        self.load_model = load_model
        self.align_function = align
        self.load_align_model = load_align_model
        self.diarization_pipeline = DiarizationPipeline
        self.assign_function = assign_word_speakers
        self.audio = None

    def transcribe(self, path, initial_prompt=None):
        report_step('decode')
        self.audio = self.load_audio(path)
        report_step('whisper')
        options = {'beam_size': 5, 'best_of': 5}
        if initial_prompt:
            options['initial_prompt'] = initial_prompt
        model = self.load_model('large-v3', device='vulkan', compute_type='float32',
                                whisper_cpp_url=os.environ.get('WHISPER_CPP_URL', 'http://127.0.0.1:8090'),
                                asr_options=options,
                                local_files_only=True)
        return model.transcribe(self.audio, batch_size=8)

    def align(self, result, path, fallback_warnings=None):
        if not result['segments']:
            return copy.deepcopy(result)
        if self.audio is None:
            self.audio = self.load_audio(path)
        try:
            model, metadata = self.load_align_model(result['language'], device='vulkan', model_cache_only=True)
        except (FileNotFoundError, ValueError) as error:
            raise AlignmentUnavailableError(
                f"Word alignment unavailable for {result['language']}; cached language assets unsupported or missing. Original ASR segment timing only."
            ) from error
        unaligned_count = 0

        def align_segments(segments):
            nonlocal unaligned_count
            try:
                return self.align_function(segments, model, metadata, self.audio, device='vulkan')
            except RuntimeError as error:
                if (fallback_warnings is None or metadata.get('type') != 'crispasr'
                        or str(error) != 'CrispASR Vulkan alignment returned no words'):
                    raise
                if len(segments) == 1:
                    unaligned_count += 1
                    return {'segments': [{**segments[0], 'words': []}], 'word_segments': []}
            # The backend aborts the whole batch. Bisect only failed batches
            # to recover the good segments using the same loaded model.
            middle = len(segments) // 2
            first = align_segments(segments[:middle])
            second = align_segments(segments[middle:])
            return {key: first[key] + second[key] for key in ('segments', 'word_segments')}

        try:
            aligned = align_segments(result['segments'])
            if unaligned_count:
                fallback_warnings.append(
                    f'Word alignment returned no words for {unaligned_count} segments; Whisper segment timings retained.')
            aligned['language'] = result['language']
            return aligned
        finally:
            if hasattr(model, 'close'):
                model.close()

    def diarize(self, path):
        pipeline = self.diarization_pipeline(device='vulkan')
        frame = pipeline(path)
        return frame[['start', 'end', 'speaker']].to_dict(orient='records')

    def assign(self, intervals, result):
        import pandas as pd
        return self.assign_function(pd.DataFrame(intervals), result)

    write = staticmethod(write_transcript)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['transcribe', 'realign', 'relabel'])
    parser.add_argument('--audio')
    parser.add_argument('--relabel-input')
    parser.add_argument('--output-dir', required=True)
    parser.add_argument('--segments')
    parser.add_argument('--diarization')
    parser.add_argument('--meeting-context')
    args = parser.parse_args()
    if args.command == 'relabel':
        if not args.relabel_input or args.audio:
            parser.error('relabel requires --relabel-input without audio')
        stored = json.loads(Path(args.relabel_input).read_text())
        output = Path(args.output_dir)
        output.mkdir(parents=True, exist_ok=True, mode=0o700)
        result = relabel_transcript(stored['native'], stored['display'], stored['diarization'],
                                    stored['context'], stored['timeline'], output, write_transcript)
        save_json(output / 'result.json', result)
        return
    if not args.audio:
        parser.error('transcribe and realign require --audio')
    if args.command == 'transcribe':
        context = json.loads(Path(args.meeting_context).read_text()) if args.meeting_context else None
        transcribe(args.audio, args.output_dir, WhisperXEngine(), context)
    else:
        if not args.segments or not args.diarization:
            parser.error('realign requires --segments and --diarization')
        mapping = json.loads(Path(args.meeting_context).read_text())['speakerMapping'] if args.meeting_context else None
        realign(args.audio, args.segments, args.diarization, args.output_dir, WhisperXEngine(), mapping)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Node captures this pipe and allowlists fields before writing to the journal.
        print('MEETBOT_ERROR ' + json.dumps({
            'name': type(error).__name__, 'message': str(error)[:1024],
        }), flush=True)
        raise
