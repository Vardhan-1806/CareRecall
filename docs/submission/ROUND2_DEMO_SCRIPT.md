# CareRecall Round 2 demo (target: 2:35)

Record one continuous, readable walkthrough with fictional data. Keep the browser at 100% zoom, close DevTools, and show the app itself. The dashboard permits a public or unlisted YouTube video up to 3 minutes; do not show secrets or real patient details.

## Before recording

1. Start the submission profile with `docker compose up --build` and open `http://localhost:3000`.
2. Use the fictional seeded records only. Verify the patient share is active and opens in a second tab before recording.
3. In the clinic dashboard, prepare one fictional instruction in the record's language and confirm it. If the speech assistant has no AI provider, leave it unconfigured and demonstrate the clinic-question fallback. Do not imply the AI answer is active.
4. Check the microphone permission and recognition support in the browser. If the microphone is unavailable, show the typed question fallback and say so plainly; never fake a live voice interaction.
5. Set a phone viewport in browser developer tools only if doing so keeps the interaction legible. Do not say a physical phone was tested.

## Timed narration and actions

| Time | Show / do | Suggested narration |
| --- | --- | --- |
| 0:00–0:15 | CareRecall home and intro | “CareRecall helps people revisit clinic-confirmed instructions by listening and speaking, instead of relying only on a text-heavy note.” |
| 0:15–0:45 | Clinic dashboard; create a fictional patient instruction, review and confirm | “A clinic staff member enters the exact instruction. A clinician reviews and confirms it before a patient can open it.” |
| 0:45–1:00 | Generate QR/share link; open the patient view | “The QR or share link opens only the confirmed wording. This uses fictional demo data.” |
| 1:00–1:35 | Patient page; play the instruction aloud, then open Talk to CareRecall and speak one question | “The patient can hear the approved instruction and ask a question by voice. The browser converts speech to text; audio is not stored by CareRecall.” |
| 1:35–2:05 | With provider absent, choose Ask my clinic instead; show the clinic inbox and reply | “No AI key is configured in this demo, so CareRecall routes the question to the clinic instead of inventing an answer. Staff can reply from the clinic inbox.” |
| 2:05–2:25 | Show Teach-Back briefly, then mention fallback / limits | “Patients can say what they understood. Most responses go to human review; the narrow sample check is only a demo and does not establish adherence.” |
| 2:25–2:35 | End on the main patient experience / safety note | “This is a staging prototype, not medical advice or a production clinic service. Voice availability depends on browser and device support.” |

## Recording checklist

- Final runtime is below 3:00 and the spoken-question interaction is visible and audible.
- Show no console tokens, `.env`, account email, private share tokens, or real medical information.
- Use the actual running app. Do not simulate clicks, splice in a fabricated answer, or claim AI/OCR/push/Telugu/phone-camera support that was not tested.
- Keep the title, narration, and final screen readable. Upload as Public or Unlisted only after reviewing the final local file.
