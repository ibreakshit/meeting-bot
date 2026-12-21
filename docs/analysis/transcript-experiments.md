# Transcript experiments

## Calendar hints

The offline A/B held the recording, m5 runner, language handling, model and downstream stages constant and added a short calendar-derived initial prompt in arm B.
The installed whisper.cpp adapter supported an initial prompt and rejected hotwords.
The comparison covered 11 of 14 meetings and judged changed regions using unprompted audio clip re-decodes.

| Measure | Result |
| --- | ---: |
| Better changed regions | 272 |
| Worse changed regions | 277 |
| Same or inconclusive changed regions | 570 |
| Confirmed hint occurrences fixed / lost | 19 / 0 |
| Likely unsupported hint insertions / requiring further listening | 2 / 1 |
| Comparable runner time across 10 pairs, A / B | 1470.6 s / 1470.2 s |

One hinted alignment run failed when CrispASR returned no words for a short segment, so the offline replay preserved its segment timing and excluded that pair from the runtime comparison.
The clip reference used the same model family and could repeat its errors.
The results support hints as a vocabulary aid with some insertion risk, while the overall quality count was roughly even and the measured timing difference was negligible.
[PR #16](https://github.com/ibreakshit/meeting-bot/pull/16) shipped meeting context alongside the speaker naming work.

## Exact-quote replay

The offline replay examined 77 saved correction proposals across 14 jobs, all rejected by the deployed validator.
There were 73 source quote mismatches at the proposed offsets and four invalid ranges, yet every original quote appeared verbatim somewhere in its declared segment.
[Draft PR #14](https://github.com/ibreakshit/meeting-bot/pull/14) prototyped recovery for unique exact quotes while retaining safety checks for ambiguous and protected edits.

| Review judgment | All rejected proposals | Would apply with prototype |
| --- | ---: | ---: |
| Real fix | 7 | 5 |
| Neutral | 34 | 14 |
| Harmful | 32 | 26 |
| Uncertain | 4 | 4 |
| Total | 77 | 49 |

Unique quote matching corrected the target location, while repeated words, edits within larger words and plausible changes to meaning still made it through.
Judgments combined segment context and audio excerpts re-decoded with the same model family.
Median correction model time was 3 min 42 s per job and the maximum was 51 min 50 s before any realignment.
The decision was to keep automatic correction off and retain the prototype for offline evaluation.
