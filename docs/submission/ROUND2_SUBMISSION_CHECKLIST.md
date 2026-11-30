# Round 2 submission checklist

Dashboard checked while signed in on 29 November 2026. The dashboard says the final deadline is **30 November, 11:59 pm IST** and permits only one submission. Its “Build requirements” panel says:

Round 1 was **BolHisab**, a voice-first kirana bookkeeping assistant. The dashboard allows either continuing Round 1 or starting a new idea. This submission is a clearly labeled new idea, CareRecall, in the official **Healthcare** track; do not describe it as an extension of BolHisab. The public [challenge page](https://hackos.scaler.com/wispr/) lists Healthcare as a track and describes the overall challenge as building voice-first tools for India.

- Keep the GitHub repository public.
- Include `docker-compose.yml`; port 3000 must show the app, not a default server page.
- Start with `docker compose up`, no `.env` and no real keys. List environment variables as placeholders in `.env.example`. A key-dependent feature may say the key is not set.
- Include original hackathon code (the dashboard says about 300 lines or more; this repository substantially exceeds that).
- Publish an actual product demo on YouTube as Public or Unlisted, up to three minutes.
- Provide a PDF with readable, selectable written content covering problem/solution, intended users and potential user count, dependencies and what happens if costs/services fail, and launch plan.
- The live link is optional and is a small bonus only if it works.
- No official Docker Compose template is required; the dashboard points to Docker's official getting-started guide.

The deck's population context comes from the Government of India's [Health & Family Welfare Statistics in India 2023, Table B.1.7](https://www.mohfw.gov.in/sites/default/files/Publication%20Health%20and%20Family%20Welfare%20Statistics%20in%20India%202023.pdf). The table projects 227.43 million people aged 60+ in 2036 using the Technical Group report (July 2020). This is a demographic projection only, not CareRecall's user count, demand, or addressable market. The problem statement is explicitly a hypothesis; no clinical outcomes, prevalence, or CareRecall user-research results are claimed. The proposed 10–20 volunteer cohort is a planning assumption, not a recruited or studied group. Provider costs have not been priced or verified.

## Prepared locally

- [CareRecall pitch deck](CareRecall_Round2_Pitch_Deck.pdf) (generated from `generate_pitch_deck.mjs`).
- The cover includes the CareRecall logo from `public/logo.png`.
- [Demo narration and recording plan](ROUND2_DEMO_SCRIPT.md), targeted at 2:35.
- `docker-compose.yml` runs the fictional local demo on port 3000 without Supabase, OCR, AI, push, or `.env` credentials.
- README and `.env.example` explain the key-free path and optional integrations.

## Before final submission

- Ask a friend to clone the public repository and run `docker compose up --build` on their computer, if time permits.
- Verify the first screen on port 3000 and the full fictional clinic-to-patient-to-clinic loop.
- Record and review the actual voice interaction, keeping the final video at or below three minutes.
- Create the public GitHub repository and push only after checking the staged file list and excluding local `.env`, runtime data, and patient links.
- Upload the reviewed video to YouTube as Public or Unlisted.
- Submit the GitHub URL, video URL, pitch deck PDF, and optional live URL in the dashboard. The dashboard submission is one-way; check every field before submitting.

No external publishing or dashboard submission has been performed.
