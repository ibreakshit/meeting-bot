# Paragraphs in long transcript turns

The drawer originally rendered each consecutive run of timed segments from one speaker as a single block.
The study compared a pause and sentence-length baseline with Gemma 4 E2B and E4B on 77 eligible long turns across four recordings.
E4B split 76 turns, E2B split 60 and the baseline split 52.
E2B sometimes left long blocks intact or produced fragments, while E4B gave more consistent results in the examples reviewed.

| Sample | Eligible turns | Baseline split | E2B split / wall time | E4B split / wall time |
| --- | ---: | ---: | ---: | ---: |
| A | 22 | 19 | 17 / 11.29 s | 22 / 17.16 s |
| B | 21 | 16 | 17 / 8.11 s | 21 / 14.41 s |
| C | 26 | 16 | 19 / 11.44 s | 26 / 19.07 s |
| D (Korean) | 8 | 1 | 7 / 2.85 s | 8 / 5.12 s |

The Korean sample contained six sentence-end candidates and no pauses of 1.5 seconds or longer in eligible turns.
Both models made use of segment boundaries, while the pause-based rule rarely split this sample.

## Method and decision

The rule-based baseline took 1 to 3 ms per recording and counted whitespace-delimited words.
Both models received the same batches of turns with at least 57 words and chose from numbered positions at sentence ends and ASR joins.
Each returned 24 valid responses, and removing inserted breaks reproduced all 245 original turns in each output.
The Q6_K models ran in separate llama.cpp processes on m5 with Vulkan offload.
Wall times include queue checks and requests after model load.

[PR #29](https://github.com/ibreakshit/meeting-bot/pull/29) published validated E4B break offsets with deterministic fallback.
The original segment text and timestamps remain available, and the [rollout record](../operations/2026-12-04-transcript-paragraphs.md) has browser validation with synthetic English and Korean examples.
