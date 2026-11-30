# Activity Log Coach

## Inspiration

I had no objective way to judge my condition, so I never knew how to plan a workout. A workout log records what happened, but it does not tell me what to do today. Yesterday's hard leg session and last night's short sleep should both shape today's training. I wanted a small tool that records, analyzes, and recommends, without requiring an account or sending every check-in to a server.

## What it does

Activity Log Coach reads your last 7 days and today's sleep, soreness, energy, and optional notes picked from a list, then plans today: **Today**, **Avoid**, **Meal**, and a short explanation. The Today screen asks how you feel, then shows **Today's condition** (Recover, Go easy, or Ready to train) with each reason checked against the same thresholds every day, and the plan in the same place, with what it was based on and where it was made. After training, **Log this workout** opens a sheet prefilled from the plan to confirm the minutes and effort actually done, and **This week** shows strength days and cardio minutes against WHO targets, which areas are untrained, and the next step. It opens with labeled sample workouts, including yesterday's RPE 9 squats, so the recovery decision is easy to inspect.

**AI report** (from This week) is where the model goes deeper: it reads the whole week and writes four sections, **Overview**, **Injury watch** (where strain tends to come from in the exercises you logged, with one form or load cue each), **Direction** for the next 7 days, and **Try next** (exercises you have not logged, for areas you skipped). Code computes the week's facts first and removes medical claims, numbers that are not in your data, and claims your log does not support, such as back-to-back hard days that did not happen. It is not medical advice.

The app tries on-device AI first. A downloaded Gemini Nano model can write another brief while the already-open page is offline. If local AI is unavailable, the user can explicitly allow cloud fallback. Each result reports where it was generated and how long it took. Offline reloads are not supported; the app and model must be loaded first.

## How we built it

The interface uses vanilla JavaScript and Vite. With Firebase configured, Firebase AI Logic handles hybrid inference: `PREFER_ON_DEVICE` when cloud consent, configuration, and connectivity are present; `ONLY_ON_DEVICE` otherwise. Gemini Nano runs in Chrome. The cloud fallback is Gemini 3.5 Flash Lite (`gemini-3.5-flash-lite`). The source label follows the response's `inferenceSource`, including `in_cloud` for a cloud result.

Cloud requests use Firebase App Check with reCAPTCHA Enterprise. App Check initializes only when an allowed cloud-capable request begins. A separate local Firebase app instance prevents an earlier local request from reusing an AI service without App Check. When Firebase configuration is absent, a native Chrome compatibility path supports local-only inference because the installed SDK still requires configuration for local calls.

Code computes recovery facts before inference. RPE 8 or higher flags the trained body area within the recovery window. Logs store dates, so the roughly 48-hour rule is implemented as today and yesterday. Sleep, soreness, and energy determine readiness. The week steers today: an area not trained in the last 7 days is suggested first, and the week numbers come from code. The model writes the brief; `checkBrief` checks its training advice against those facts and substitutes a deterministic plan when the wording contradicts them. Notes are picked from a fixed list, never typed, so nothing a user writes reaches the model: no prompt injection, and the cloud model can't be used as a free chatbot.

Cloud fallback is a consent toggle, off by default. There are no accounts or analytics. Workouts, check-in, and preference stay in `localStorage`; briefs stay in memory. With cloud consent, recent workouts and the check-in may be sent to Gemini when local inference is unavailable.

## Challenges we ran into

**Small-model consistency:** Prompt wording alone did not keep every brief within the recovery rules. Moving facts and permitted training choices into code made the boundary testable while preserving model-written wording. That left the daily plan mostly to code, so the AI report gives the model the open-ended part: analysis, risk cues and new exercises, with code checking facts instead of choosing words. We also tried a one-line coach note on the plan; in 9 real Nano runs only 4 passed the fact check and most were generic, so we left it out.

**First-run latency:** The first brief after a page load took about 10 seconds. We added a best-effort idle warm-up and a delayed explanation of the wait. Warm-up does not automatically download a model or guarantee that the first request is fast.

**App Check provider change:** We changed the App Check integration to reCAPTCHA Enterprise and checked cloud generation with that provider. Local and cloud initialization also needed separate handling so that allowing cloud after a local request used App Check correctly.

## Accomplishments

In real-app checks, on-device briefs took about **2.6–2.9 seconds**, and cloud fallback took about **4.8 seconds** with `inferenceSource: "in_cloud"`. These are observed runs, not performance guarantees; the first-run delay above still matters.

With energy Low and Sore lower back picked, the verdict dropped to Recover and Gemini Nano planned rest or an easy 15–20 min walk, still avoiding yesterday's hard legs. With the sample week cleared and a great check-in (8 h sleep, soreness 0, energy High), it reached Ready to train with 30 minutes of normal leg training. **106 unit tests pass**, covering recovery, the week summary, parsing, consent, source reporting, storage, loading states, and SDK routing with simulated boundaries.

## What we learned

Hybrid inference needs an understandable boundary: users should see where their data went and choose whether cloud use is allowed. Model availability, first-run loading, and incomplete configuration are normal states that need useful explanations. Separating recovery decisions from generated language made inconsistent output easier to detect and correct.

## What's next

Read heart rate and sleep from a watch instead of asking, show today's condition as a score, and add a Korean interface. Add an offline app shell, export and import for local logs, and broader testing across Chrome-supported hardware.

## Built during the hackathon

All project code was written during **November 24 – December 1, 2026** for #BuildHybridAI, including the app, AI integration, prompts, tests, and submission scripts.

## Pre-existing work

The color palette (black and lime) comes from the author's own **Activity Log** app. No other code was reused. Firebase, Vite, Playwright, FFmpeg, and the Manrope and IBM Plex Sans fonts (SIL Open Font License) are existing third-party tools and assets. The code was written with AI coding assistants (OpenAI Codex and Claude Code) under the author's direction.

## Built with

JavaScript · Firebase AI Logic · Gemini Nano · Gemini 3.5 Flash Lite · Firebase App Check · reCAPTCHA Enterprise · Chrome Prompt API · Vite · HTML · CSS · localStorage · Playwright · FFmpeg
