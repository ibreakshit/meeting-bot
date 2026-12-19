# Paragraphs in long transcript turns

**Gemma E4B read best overall. E2B is too inconsistent to use on its own.** E4B broke up 76 of 77 eligible turns, versus 60 for E2B and 52 for the baseline. E2B often left one long block while splitting another into fragments. Across eligible turns, E2B produced 35 paragraphs under 15 words and 27 over 100 words. E4B produced 21 and 16, respectively. The baseline was steady in punctuated English and barely split the Korean transcript.

The published displays still contain separate timed ASR segments. The dashboard groups consecutive segments with the same speaker ID into one `<p>` and appends their text, so a long turn wraps as one continuous block. None of the 245 turns contained existing newlines. The `pre-wrap` style already renders breaks when present. Separately, the drawer's template literal emits `/s$/` and `/^s/` from its intended whitespace checks. The experiment preserved the actual browser-rendered text, including its existing spacing. [ASR display exporter](../../scripts/transcription/whisperx_runner.py#L62), [display API](../../src/scheduler/transcripts.ts#L12), [drawer rendering](../../src/scheduler/transcriptView.ts#L119), [drawer CSS](../../src/scheduler/transcriptView.ts#L42)

| Published meeting | Eligible turns | Baseline split | E2B split / wall time | E4B split / wall time |
| --- | ---: | ---: | ---: | ---: |
| Scout monthly | 22 | 19 | 17 / 11.29 s | 22 / 17.16 s |
| Lili-o monthly | 21 | 16 | 17 / 8.11 s | 20 / 14.41 s |
| Fanz quarterly | 26 | 16 | 19 / 11.44 s | 26 / 19.07 s |
| AutoLabs monthly (Korean) | 8 | 1 | 7 / 2.85 s | 8 / 5.12 s |

The Korean sample had six sentence-end candidates and zero pauses of 1.5 seconds or longer in eligible turns. Both models used segment boundaries to recover structure. In the AutoLabs excerpt, E2B starts a new paragraph when the speaker turns to their own fund search. E4B misses that transition and splits a later clause. In Lili-o, E2B breaks a single thought into three paragraphs. E4B keeps more of it together, while the baseline finds a cleaner sentence boundary. The four short excerpts are illustrative. The counts cover the complete meetings.

![Scout monthly transcript excerpt in the current view, baseline, E2B and E4B](assets/transcript-paragraphs/scout.png)

![Lili-o monthly transcript excerpt in the current view, baseline, E2B and E4B](assets/transcript-paragraphs/lili-o.png)

![Fanz quarterly transcript excerpt in the current view, baseline, E2B and E4B](assets/transcript-paragraphs/fanz.png)

![AutoLabs monthly Korean transcript excerpt in the current view, baseline, E2B and E4B](assets/transcript-paragraphs/autolabs.png)

## Test conditions

- The baseline used a pause of at least 1.5 seconds after 15 words, or a sentence end after 45 words, with at least 12 words left in the turn. It took 1–3 ms per meeting on uvm. Word counts used whitespace-delimited tokens, including for Korean.
- Both models received identical batches of turns of at least 57 words, with numbered break positions at sentence ends and whitespace-delimited ASR joins. Only the validated JSON position array was used. Both models returned 24 valid responses each, with zero malformed JSON, invalid positions, empty responses or arrays, and timeouts. Removing the inserted breaks reproduced the exact input for all 245 turns in each approach. All 245 inputs matched the live renderer's text when replayed in local Chromium. The six existing drawer tests and two scratch tests passed.
- Gemma 4 E2B IT Q6_K was downloaded to scratch on m5 and matched the published SHA-256. E4B used the installed Gemma 4 E4B IT Q6_K weights. Each used a separate loopback llama.cpp process with all layers offloaded to the Radeon 8060S via Vulkan. Timings include queue checks and requests after model load. WhisperX and the existing inference services stayed up. The transcript queue was idle at each request, so these figures measure co-residency with production services rather than concurrent WhisperX inference. [E2B weights](https://huggingface.co/unsloth/gemma-4-E2B-it-GGUF/blob/33041d4cab651296108f917b522e5e913f064676/gemma-4-E2B-it-Q6_K.gguf)

## If approved

Add break positions to the published display revision after speaker labeling, render them in the drawer without changing segment text or correction offsets, and use deterministic breaks if inference fails. Backfill existing displays from stored artifacts without replaying WhisperX. The re-label path already republishes originals, but would need to publish when only formatting changes and handle any corrected display the dashboard can still select. Production was read-only during the experiment. [Re-label command](../../src/transcription/relabel.ts), [existing unchanged-label exit](../../scripts/transcription/whisperx_runner.py#L145)
