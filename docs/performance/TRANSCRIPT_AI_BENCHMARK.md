# Transcript AI Benchmark

Which local model and which prompts should QuickRec use for summaries, tasks and questions?

**Result:** Qwen 2.5 1.5B with the revised prompts is the default. It passed 67 of 81 checks, against 49 for Qwen 2.5 0.5B with the same prompts. On the GPU it takes about 0.6 seconds per answer.

## Measurements

Measured on 27 December 2026 on an AMD Ryzen 7 7435HS (8 cores, 16 GB RAM) with an NVIDIA GeForce RTX 4060 Laptop GPU (8 GB). Runtime: llama.cpp b12973 with CUDA 12.4, Q4_K_M models, three runs.

| Model | File | Prompts | Checks passed | Seconds per answer | Tokens per second |
|---|---|---|---|---|---|
| Qwen 2.5 0.5B | 491 MB | previous | 55 / 81 | 0.77 | 223 |
| Qwen 2.5 0.5B | 491 MB | revised | 49 / 81 | 0.82 | 215 |
| Qwen 2.5 1.5B | 1.1 GB | previous | 60 / 81 | 0.57 | 123 |
| **Qwen 2.5 1.5B** | 1.1 GB | **revised** | **67 / 81** | 0.58 | 119 |

The 1.5B model gives shorter answers, so it finishes sooner despite its lower token rate.

On the CPU of the same PC, the 1.5B model with the revised prompts needed 3.6 seconds per answer at 25 tokens per second (two runs, 45 of 54 checks).

### Results by task (1.5B, GPU)

| Task | Previous prompts | Revised prompts |
|---|---|---|
| Summary | 14 / 15 | 13 / 15 |
| Key points | 15 / 15 | 12 / 15 |
| Tasks | 12 / 18 | 12 / 18 |
| Five questions | 14 / 18 | 16 / 18 |
| Cleanup | 5 / 15 | 14 / 15 |

The revised prompts mainly fix the cleanup, which used to drop lines, and make the model more likely to say that something is not in the transcript. Key points became worse in this test.

## Why answers were slow

Earlier versions installed the CUDA build of llama.cpp without the CUDA libraries, which are a separate download. The server then found no GPU and computed on the CPU without an error, although it was labelled as GPU. With the libraries installed, the same PC generates about five times as many tokens per second.

## Method and limits

`tools/bench-transcript-ai.mjs` asks each model for a summary, key points, tasks, five questions and a cleanup of an invented German meeting. Fixed patterns check whether known facts appear, whether overviews are clearly shorter than the transcript, and whether the cleanup keeps every line.

- This is one short, invented meeting. The numbers rank models; they do not predict accuracy on real recordings.
- Patterns do not notice every wrong statement. Both models still assign some tasks to the wrong person.
- Long transcripts that are condensed section by section were not measured.
- Models over 2 GB are excluded.
