import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock
from whisperx_runner import transcribe


class RunnerTests(unittest.TestCase):
    def engine(self, segments=None):
        result = {'segments': segments if segments is not None else [
            {'text': 'hello', 'start': 0, 'end': 1, 'words': [{'word': 'hello'}]}], 'language': 'en'}
        return Mock(transcribe=Mock(return_value=result),
                    align=Mock(side_effect=lambda result, audio, **kwargs: result),
                    diarize=Mock(return_value=[{'start': 0, 'end': 1, 'speaker': 'SPEAKER_00'}]),
                    assign=Mock(side_effect=lambda intervals, result: result),
                    write=Mock())

    def test_preserves_native_and_diarization_separately(self):
        engine = self.engine()
        with tempfile.TemporaryDirectory() as directory:
            transcribe('audio.wav', directory, engine)
            raw = json.loads((Path(directory) / 'transcript.json').read_text())
            display = json.loads((Path(directory) / 'display.json').read_text())
            self.assertNotIn('id', raw['segments'][0])
            self.assertEqual(display['segments'][0]['id'], 'segment-000000')
            self.assertNotIn('start', raw['segments'][0]['words'][0])
            self.assertEqual(len(json.loads((Path(directory) / 'diarization.json').read_text())), 1)
            self.assertEqual(engine.diarize.call_count, 1)
            self.assertTrue((Path(directory) / 'result.json').exists())

    def test_silence_is_valid(self):
        with tempfile.TemporaryDirectory() as directory:
            transcribe('audio.wav', directory, self.engine([]))
            self.assertEqual(json.loads((Path(directory) / 'display.json').read_text())['segments'], [])

    def test_failure_never_announces_completion(self):
        engine = self.engine()
        engine.align.side_effect = RuntimeError('alignment unavailable')
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(RuntimeError):
                transcribe('audio.wav', directory, engine)
            self.assertFalse((Path(directory) / 'result.json').exists())


class RealignmentTests(unittest.TestCase):
    def test_realigns_each_owned_window_and_reuses_diarization(self):
        from whisperx_runner import realign
        engine = RunnerTests().engine()
        def align(result, audio):
            text = result['segments'][0]['text']
            return {'language': 'en', 'segments': [
                {'text': text, 'start': 4, 'end': 6, 'words': [
                    {'word': 'Google', 'start': 4, 'end': 5},
                    {'word': 'Meet', 'start': 5, 'end': 6}]}]}
        engine.align.side_effect = align
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = {'language': 'en', 'segments': [{'id': 's1', 'text': 'Google Meet', 'start': 4, 'end': 6, 'words': []}]}
            save = root / 'segments.json'
            save.write_text(json.dumps(source))
            diarization = root / 'saved.json'
            diarization.write_text(json.dumps([{'start': 4, 'end': 6, 'speaker': 'SPEAKER_00'}]))
            before = save.read_bytes()
            realign('audio.wav', save, diarization, root / 'out', engine)
            result = json.loads((root / 'out/transcript.json').read_text())
            self.assertEqual(len(result['word_segments']), 2)
            display = json.loads((root / 'out/display.json').read_text())
            self.assertEqual(display['segments'][0]['id'], 's1')
            self.assertEqual(display['segments'][0]['text'], 'Google Meet')
            self.assertEqual(engine.transcribe.call_count, 0)
            self.assertEqual(engine.diarize.call_count, 0)
            self.assertEqual(before, save.read_bytes())

    def test_missing_alignment_is_never_fabricated(self):
        from whisperx_runner import realign
        engine = RunnerTests().engine()
        engine.align.side_effect = lambda result, audio: {'segments': [{'text': 'hello', 'words': [{'word': 'hello'}]}]}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'segments.json').write_text(json.dumps({'language': 'ko', 'segments': [{'id': 's', 'start': 0, 'end': 1, 'text': 'hello'}]}))
            (root / 'saved.json').write_text('[]')
            realign('audio', root / 'segments.json', root / 'saved.json', root / 'out', engine)
            word = json.loads((root / 'out/transcript.json').read_text())['word_segments'][0]
            self.assertNotIn('start', word)


class DiagnosticTests(unittest.TestCase):
    def test_printed_and_logged_cpu_fallback_are_retained(self):
        import logging
        engine = RunnerTests().engine()
        def align(result, audio, **kwargs):
            print('GPU FALLBACK WARNING: forced alignment using CPU backend')
            logging.getLogger('whisperx').warning('GPU FALLBACK WARNING: speech activity using CPU backend')
            return result
        engine.align.side_effect = align
        with tempfile.TemporaryDirectory() as directory:
            transcribe('audio.wav', directory, engine)
            result = json.loads((Path(directory) / 'result.json').read_text())
            self.assertTrue(any('forced alignment' in item for item in result['warnings']))
            self.assertTrue(any('speech activity' in item for item in result['warnings']))


class SpeakerTests(unittest.TestCase):
    def test_corrected_display_uses_fresh_speaker_labels(self):
        from whisperx_runner import realign
        engine = RunnerTests().engine()
        engine.align.side_effect = lambda result, audio: {'segments': [{'text': 'Google Meet', 'start': 0, 'end': 1,
            'speaker': 'SPEAKER_01', 'words': [{'word': 'Google', 'start': 0, 'end': .5, 'speaker': 'SPEAKER_00'},
                                           {'word': 'Meet', 'start': .5, 'end': 1, 'speaker': 'SPEAKER_01'}]}]}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'segments.json').write_text(json.dumps({'language': 'en', 'segments': [{'id': 's', 'start': 0, 'end': 1, 'text': 'Google Meet', 'speaker': 'SPEAKER_99'}]}))
            (root / 'saved.json').write_text('[]')
            realign('audio', root / 'segments.json', root / 'saved.json', root / 'out', engine)
            display = json.loads((root / 'out/display.json').read_text())['segments'][0]
            self.assertEqual(display['speaker'], 'SPEAKER_00 / SPEAKER_01')
            self.assertEqual(display['id'], 's')


class UnsupportedAlignmentTests(unittest.TestCase):
    def test_missing_language_aligner_preserves_original_with_visible_warning(self):
        from whisperx_runner import AlignmentUnavailableError
        engine = RunnerTests().engine()
        engine.transcribe.return_value['language'] = 'ko'
        engine.align.side_effect = AlignmentUnavailableError('Word alignment unavailable for ko; original ASR segment timing only.')
        with tempfile.TemporaryDirectory() as directory:
            transcribe('audio.wav', directory, engine)
            native = json.loads((Path(directory) / 'transcript.json').read_text())
            metadata = json.loads((Path(directory) / 'result.json').read_text())
            self.assertEqual(native['language'], 'ko')
            self.assertEqual(native['segments'][0]['text'], 'hello')
            self.assertNotIn('start', native['segments'][0]['words'][0])
            self.assertTrue(any('alignment unavailable for ko' in warning for warning in metadata['warnings']))
            self.assertEqual(engine.diarize.call_count, 1)


class RoundedAlignmentTests(unittest.TestCase):
    def test_native_centisecond_rounding_is_preserved_without_clamping(self):
        from whisperx_runner import realign
        engine = RunnerTests().engine()
        engine.align.side_effect = lambda result, audio: {'segments': [{'text': 'hello', 'words': [{'word': 'hello', 'start': 13.06, 'end': 13.5}]}]}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'segments.json').write_text(json.dumps({'language': 'en', 'segments': [{'id': 's', 'text': 'hello', 'start': 13.061, 'end': 14.061}]}))
            (root / 'saved.json').write_text('[]')
            realign('audio', root / 'segments.json', root / 'saved.json', root / 'out', engine)
            word = json.loads((root / 'out/transcript.json').read_text())['word_segments'][0]
            self.assertEqual(word['start'], 13.06)

    def test_word_outside_rounding_tolerance_is_rejected(self):
        from whisperx_runner import realign
        engine = RunnerTests().engine()
        engine.align.side_effect = lambda result, audio: {'segments': [{'text': 'hello', 'words': [{'word': 'hello', 'start': 12.9, 'end': 13.5}]}]}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'segments.json').write_text(json.dumps({'language': 'en', 'segments': [{'id': 's', 'text': 'hello', 'start': 13.061, 'end': 14.061}]}))
            (root / 'saved.json').write_text('[]')
            with self.assertRaisesRegex(ValueError, 'outside'):
                realign('audio', root / 'segments.json', root / 'saved.json', root / 'out', engine)
            self.assertFalse((root / 'out/result.json').exists())


class NamedSpeakerTests(unittest.TestCase):
    def test_overlap_silence_unmatched_and_phone_dial_in(self):
        from whisperx_runner import map_speakers
        diarization = [{'speaker': f'SPEAKER_{i:02}', 'start': start, 'end': end}
                       for i, (start, end) in enumerate([(0, 8), (8, 16), (16, 24), (24, 32)])]
        observed = [{'name': name, 'start': start, 'end': end}
                    for name, start, end in [('Jiho', 0, 6), ('Jiho', 2, 5), ('Benjamin', 3, 4),
                                             ('Dial-in', 8, 15), ('Benjamin', 16, 20), ('Jiho', 16, 20)]]
        mapping = map_speakers(diarization, observed)
        self.assertEqual(mapping, {'SPEAKER_00': {'name': 'Jiho', 'confidence': .7812},
                                   'SPEAKER_01': {'name': 'Dial-in', 'confidence': .9062}})
        self.assertEqual(map_speakers([], observed), {})
        self.assertEqual(map_speakers(diarization, []), {})

    def test_short_speaker_is_named_after_padding_and_merging_talking_intervals(self):
        from whisperx_runner import map_speakers
        diarization = [{'speaker': 'SPEAKER_01', 'start': 0, 'end': 2}]
        observed = [{'name': 'Josh Bunyan', 'start': 0.25, 'end': 0.75},
                    {'name': 'Josh Bunyan', 'start': 1, 'end': 1.5}]

        self.assertEqual(map_speakers(diarization, observed),
                         {'SPEAKER_01': {'name': 'Josh Bunyan', 'confidence': 0.875}})

    def test_diarized_speaker_with_two_distinct_voices_stays_unnamed(self):
        from whisperx_runner import map_speakers
        diarization = [{'speaker': 'SPEAKER_01', 'start': 0, 'end': 4}]
        observed = [{'name': 'Josh Bunyan', 'start': 0, 'end': 2.4},
                    {'name': 'Jiho', 'start': 2.4, 'end': 4}]

        self.assertEqual(map_speakers(diarization, observed), {})

    def test_autolabs_names_are_numbered_by_matched_talk_time(self):
        from whisperx_runner import map_speakers, named_result
        # Compact intervals reproduce the three voices and overlap ratios from AutoLabs.
        diarization = [{'speaker': 'SPEAKER_02', 'start': 0, 'end': 2},
                       {'speaker': 'SPEAKER_00', 'start': 10, 'end': 401},
                       {'speaker': 'SPEAKER_01', 'start': 500, 'end': 1179}]
        observed = [{'name': '유준하', 'start': .25, 'end': 1.39},
                    {'name': 'Jiho Kang', 'start': .25, 'end': .453},
                    {'name': '유준하', 'start': 10.25, 'end': 385.11},
                    {'name': 'Jiho Kang', 'start': 10.25, 'end': 109.53},
                    {'name': 'Jiho Kang', 'start': 500.25, 'end': 1151.59},
                    {'name': '유준하', 'start': 500.25, 'end': 614.78}]

        mapping = map_speakers(diarization, observed)
        self.assertEqual(mapping, {'SPEAKER_00': {'name': '유준하 1', 'confidence': .96},
                                   'SPEAKER_01': {'name': 'Jiho Kang', 'confidence': .96},
                                   'SPEAKER_02': {'name': '유준하 2', 'confidence': .82}})
        result = {'segments': [{'speaker': 'SPEAKER_00 / SPEAKER_02'}]}
        self.assertEqual(named_result(result, mapping)['segments'][0]['speakerName'], '유준하 1 / 유준하 2')
        self.assertEqual(named_result(result, mapping, format_for_download=True)['segments'][0]['speaker'],
                         '유준하 1 (SPEAKER_00) / 유준하 2 (SPEAKER_02)')

    def test_scout_mapping_keeps_three_distinct_names(self):
        from whisperx_runner import map_speakers
        # Scout's short Josh turn reaches the threshold after padding merges the observations.
        diarization = [{'speaker': 'SPEAKER_00', 'start': 0, 'end': 8},
                       {'speaker': 'SPEAKER_01', 'start': 10, 'end': 12},
                       {'speaker': 'SPEAKER_02', 'start': 20, 'end': 30}]
        observed = [{'name': 'Jiho Kang', 'start': 0, 'end': 8},
                    {'name': 'Josh Bunyan', 'start': 10.25, 'end': 10.75},
                    {'name': 'Josh Bunyan', 'start': 11, 'end': 11.5},
                    {'name': 'David Neilsen', 'start': 20, 'end': 30}]

        self.assertEqual(map_speakers(diarization, observed),
                         {'SPEAKER_00': {'name': 'Jiho Kang', 'confidence': 1},
                          'SPEAKER_01': {'name': 'Josh Bunyan', 'confidence': .875},
                          'SPEAKER_02': {'name': 'David Neilsen', 'confidence': 1}})

    def test_prompt_and_names_are_saved_while_original_labels_remain(self):
        engine = RunnerTests().engine()
        engine.assign.side_effect = lambda intervals, result: {
            **result, 'segments': [{**result['segments'][0], 'speaker': 'SPEAKER_00'}]}
        context = {'hint': {'text': 'Jiho, PolarPulse', 'method': 'gemma'},
                   'timeline': {'names': ['Jiho'], 'intervals': [{'name': 'Jiho', 'start': 0, 'end': 1}]}}
        with tempfile.TemporaryDirectory() as directory:
            transcribe('audio.wav', directory, engine, context)
            base = Path(directory)
            engine.transcribe.assert_called_once_with('audio.wav', initial_prompt='Jiho, PolarPulse')
            display = json.loads((base / 'display.json').read_text())['segments'][0]
            self.assertEqual((display['speaker'], display['speakerName']), ('SPEAKER_00', 'Jiho'))
            self.assertEqual(engine.write.call_args.args[0]['segments'][0]['speaker'], 'Jiho (SPEAKER_00)')
            audit = json.loads((base / 'meeting-context.json').read_text())
            self.assertEqual(audit['hint'], context['hint'])
            self.assertEqual(audit['speakerMapping']['SPEAKER_00'], {'name': 'Jiho', 'confidence': 1})


class RelabelTranscriptTests(unittest.TestCase):
    def test_short_speaker_is_named_without_changing_text_or_original_labels(self):
        import whisperx_runner
        segment = {'speaker': 'SPEAKER_01', 'text': 'Original words.', 'start': 0, 'end': 2,
                   'words': [{'word': 'Original', 'speaker': 'SPEAKER_01'}]}
        native = {'language': 'en', 'segments': [segment], 'word_segments': segment['words']}
        display = {'language': 'en', 'segments': [{**segment, 'id': 'stored-id'}]}
        diarization = [{'speaker': 'SPEAKER_01', 'start': 0, 'end': 2}]
        timeline = {'intervals': [{'name': 'Josh Bunyan', 'start': 0.25, 'end': 0.75},
                                  {'name': 'Josh Bunyan', 'start': 1, 'end': 1.5}]}
        context = {'speakerMapping': {}, 'hint': {'text': 'Josh'}}
        engine = RunnerTests().engine()
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            outcome = whisperx_runner.relabel_transcript(native, display, diarization, context, timeline, output, engine.write)
            self.assertEqual(outcome['status'], 'changed')
            self.assertEqual(outcome['after'], {'SPEAKER_01': 'Josh Bunyan'})
            revised = json.loads((output / 'display.json').read_text())['segments'][0]
            self.assertEqual(revised, {**display['segments'][0], 'speakerName': 'Josh Bunyan',
                                       'words': [{**segment['words'][0], 'speakerName': 'Josh Bunyan'}]})
            self.assertEqual(json.loads((output / 'transcript.json').read_text())['segments'][0]['text'], segment['text'])
            self.assertEqual(engine.write.call_args.args[0]['segments'][0]['speaker'], 'Josh Bunyan (SPEAKER_01)')
            self.assertNotIn('speakerName', segment)

    def test_unchanged_or_regressing_mapping_never_renders_a_revision(self):
        import whisperx_runner
        intervals = [{'speaker': 'A', 'start': 0, 'end': 2}]
        context = {'speakerMapping': {'A': {'name': 'Jiho', 'confidence': 0.8}}}
        engine = RunnerTests().engine()
        with tempfile.TemporaryDirectory() as directory:
            for name, expected in [('Jiho', 'unchanged'), ('Josh', 'regression')]:
                with self.subTest(name=name):
                    timeline = {'intervals': [{'name': name, 'start': 0, 'end': 2}]}
                    outcome = whisperx_runner.relabel_transcript({}, {}, intervals, context, timeline, Path(directory), engine.write)
                    self.assertEqual(outcome['status'], expected)
            self.assertEqual(list(Path(directory).iterdir()), [])
            engine.write.assert_not_called()


class EmptyWordAlignmentTests(unittest.TestCase):
    def test_original_keeps_unaligned_segments_and_correction_stays_strict(self):
        from whisperx_runner import WhisperXEngine, realign, write_transcript
        from unittest.mock import patch

        result = {'language': 'en', 'segments': [
            {'text': text, 'start': i, 'end': i + 1}
            for i, text in enumerate(['first', '...', '?!', 'last'])
        ]}
        failure = 'CrispASR Vulkan alignment returned no words'

        def align(segments, model, metadata, audio, device):
            aligned, words = [], []
            for segment in segments:
                if segment['text'] in ('...', '?!'):
                    raise RuntimeError(failure)
                word = {'word': segment['text'], 'start': segment['start'] + .25, 'end': segment['end']}
                aligned.append({**segment, 'words': [word]})
                words.append(word)
            return {'segments': aligned, 'word_segments': words}

        engine = WhisperXEngine.__new__(WhisperXEngine)
        engine.audio = object()
        engine.transcribe = Mock(return_value=result)
        model = Mock()
        engine.load_align_model = Mock(return_value=(model, {'type': 'crispasr'}))
        engine.align_function = align
        engine.diarize = Mock(return_value=[{'start': 0, 'end': 4, 'speaker': 'SPEAKER_00'}])
        engine.assign = lambda intervals, aligned: {**aligned, 'segments': [
            {**segment, 'speaker': 'SPEAKER_00'} for segment in aligned['segments']]}
        engine.write = write_transcript
        writer = Mock()
        with tempfile.TemporaryDirectory() as directory, patch.dict(
            'sys.modules', {'whisperx.utils': Mock(get_writer=Mock(return_value=writer))}
        ):
            root = Path(directory)
            transcribe('audio.wav', root, engine)
            segments = json.loads((root / 'display.json').read_text())['segments']
            for index in (1, 2):
                segment = segments[index]
                self.assertEqual({key: segment[key] for key in ('text', 'start', 'end')}, result['segments'][index])
                self.assertEqual(segment['words'], [])
                self.assertEqual(segment['speaker'], 'SPEAKER_00')
                self.assertEqual(writer.call_args.args[0]['segments'][index]['words'], [{'word': segment['text']}])
            self.assertEqual([segments[i]['words'][0]['start'] for i in (0, 3)], [.25, 3.25])
            metadata = json.loads((root / 'result.json').read_text())
            self.assertEqual(metadata['warnings'], ['Word alignment returned no words for 2 segments; Whisper segment timings retained.'])
            model.close.assert_called_once()

            corrected = {'language': 'en', 'segments': [{'id': 's1', **result['segments'][1]}]}
            (root / 'corrected.json').write_text(json.dumps(corrected))
            with self.assertRaisesRegex(RuntimeError, failure):
                realign('audio.wav', root / 'corrected.json', root / 'diarization.json', root / 'out', engine)
            self.assertFalse((root / 'out/result.json').exists())
