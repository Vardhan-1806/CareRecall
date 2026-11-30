import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { PNG } from 'pngjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const output = path.join(here, 'CareRecall_Round2_Pitch_Deck.pdf');
const W = 960;
const H = 540;
const C = {
  ink: '#173B35', muted: '#668078', green: '#1D6C5B', mint: '#D9F1E7', pale: '#F4F8F5',
  white: '#FFFFFF', teal: '#39B99A', gold: '#F1C77B', line: '#D9E6DF', dark: '#102D29', soft: '#EAF4EE',
};
const hex = (value) => value.replace('#', '').match(/.{2}/g).map((part) => parseInt(part, 16) / 255);
const esc = (value) => String(value).replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
const pages = [];

function page(bg = C.pale) {
  const ops = [];
  const fill = (color) => { const [r, g, b] = hex(color); ops.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`); };
  const stroke = (color) => { const [r, g, b] = hex(color); ops.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`); };
  const rect = (x, y, w, h, color, border = null, lineWidth = 1) => {
    fill(color); if (border) { stroke(border); ops.push(`${lineWidth} w`); }
    ops.push(`${x} ${H - y - h} ${w} ${h} re ${border ? 'B' : 'f'}`);
  };
  const line = (x1, y1, x2, y2, color = C.line, width = 1) => {
    stroke(color); ops.push(`${width} w ${x1} ${H-y1} m ${x2} ${H-y2} l S`);
  };
  const circle = (cx, cy, radius, color) => {
    fill(color); const k = radius * 0.55228475; const y = H - cy;
    ops.push(`${cx+radius} ${y} m ${cx+radius} ${y+k} ${cx+k} ${y+radius} ${cx} ${y+radius} c ${cx-k} ${y+radius} ${cx-radius} ${y+k} ${cx-radius} ${y} c ${cx-radius} ${y-k} ${cx-k} ${y-radius} ${cx} ${y-radius} c ${cx+k} ${y-radius} ${cx+radius} ${y-k} ${cx+radius} ${y} c f`);
  };
  const text = (x, y, value, size = 16, color = C.ink, bold = false) => {
    fill(color); ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf 1 0 0 1 ${x} ${H-y-size} Tm (${esc(value)}) Tj ET`);
  };
  const para = (x, y, value, maxChars = 55, size = 16, color = C.muted, leading = 23, bold = false) => {
    const words = value.split(/\s+/); let row = ''; let dy = 0;
    for (const word of words) {
      const next = row ? `${row} ${word}` : word;
      if (next.length > maxChars && row) { text(x, y + dy, row, size, color, bold); dy += leading; row = word; }
      else row = next;
    }
    if (row) text(x, y + dy, row, size, color, bold);
    return y + dy + leading;
  };
  const label = (x, y, value, color = C.green) => text(x, y, value.toUpperCase(), 11, color, true);
  const pill = (x, y, w, value, color = C.soft, ink = C.green) => { rect(x,y,w,28,color); text(x+12,y+7,value,11,ink,true); };
  const image = (x, y, w, h) => ops.push(`q ${w} 0 0 ${h} ${x} ${H-y-h} cm /Logo Do Q`);
  const footer = (n, dark = false) => {
    const col = dark ? '#A9C7BC' : C.muted;
    line(48, 500, 912, 500, dark ? '#31534C' : C.line);
    text(48, 510, 'CARERECALL  |  ROUND 2 PROTOTYPE', 9, col, true);
    text(880, 510, String(n).padStart(2,'0'), 9, col, true);
  };
  rect(0,0,W,H,bg);
  return { ops, rect, line, circle, text, para, label, pill, image, footer };
}

// 1. Promise and core loop.
{
  const p = page(C.dark);
  p.image(50,42,60,60); p.text(122,65,'CARE RECALL',13,'#B8D9CE',true);
  p.pill(710,62,196,'HEALTHCARE', '#254B43','#BFEBDD');
  p.text(58,142,'CareRecall',54,C.white,true);
  p.text(58,216,'Clinic instructions,',34,C.white,true);
  p.text(58,260,'clearer by voice.',34,'#65D5B5',true);
  p.text(60,298,'Round 2 Healthcare idea  |  New concept after Round 1 BolHisab',12,'#D1E5DE');
  p.para(60,322,'A voice-first way for patients to hear clinic-confirmed instructions, say what is unclear, and reach the clinic for help.',62,17,'#B7CDC5',25);
  p.rect(60,418,842,1,'#31534C');
  const xs = [76, 370, 665];
  const titles = ['CLINIC CONFIRMS','PATIENT SPEAKS','CLINIC CAN CLARIFY'];
  const notes = ['Fictional instruction, reviewed by a clinician.','Hear, ask by voice, or use typed fallback.','No unsupported answer; question returns to staff.'];
  xs.forEach((x,i) => { p.circle(x+10,462,10,[C.teal,C.gold,'#8BC5F1'][i]); p.text(x+32,450,titles[i],11,'#DDF1E9',true); p.para(x+32,472,notes[i],32,11,'#A9C7BC',15); });
  p.footer(1,true); pages.push(p.ops.join('\n'));
}

// 2. Problem, user and bounded context.
{
  const p = page();
  p.label(54,42,'01 / Problem hypothesis');
  p.text(54,67,'Can voice make clinic instructions',30,C.ink,true);
  p.text(54,105,'easier to revisit after a visit?',30,C.ink,true);
  p.para(56,158,'CareRecall is testing whether patients who prefer spoken or language-supported explanations value replaying clinician-confirmed instructions and asking the clinic for clarification. This need has not been measured in a CareRecall study.',82,15,C.muted,21);
  p.rect(56,258,402,166,C.white,C.line);
  p.label(78,278,'Intended first users');
  p.text(78,306,'Patients after a consultation',18,C.ink,true);
  p.para(78,337,'People who prefer voice or need language support; older adults and caregivers with patient permission may be included. Co-design is needed before claiming accessibility.',45,13,C.muted,18);
  p.rect(480,258,424,166,C.mint);
  p.label(502,278,'Population context, not user count');
  p.text(502,304,'227.43 million',27,C.green,true);
  p.para(502,338,'Projected population aged 60+ in India in 2036. This is demographic context, not CareRecall demand, reach, or addressable market.',58,12.5,C.ink,16);
  p.para(502,390,'Source: MoHFW (2023), HFW Statistics in India, Table B.1.7; Technical Group projection (July 2020).',72,8.5,C.muted,10);
  p.para(56,446,'Need, uptake, and benefit are hypotheses; no prevalence, clinical outcome, or user research result is claimed.',104,11,C.muted,15);
  p.footer(2); pages.push(p.ops.join('\n'));
}

// 3. End-to-end product flow.
{
  const p = page();
  p.label(54,42,'02 / The one core flow');
  p.text(54,67,'From confirmed note to a human answer',29,C.ink,true);
  const cards = [
    ['01','Clinic drafts','Staff enters a fictional instruction in the patient\'s language.'],
    ['02','Clinician confirms','Only approved wording can be shared. Edits revoke the old link.'],
    ['03','Patient opens QR','A time-limited link opens the approved instruction without a patient account.'],
    ['04','Speak or clarify','Browser speech turns a spoken question into text; with AI off, it goes to the clinic inbox.'],
  ];
  const y = 145; const w = 196; const gap = 18;
  cards.forEach((card,i) => {
    const x = 54 + i*(w+gap);
    p.rect(x,y,w,220,C.white,C.line);
    p.pill(x+16,y+16,39,card[0]);
    p.text(x+16,y+60,card[1],17,C.ink,true);
    p.para(x+16,y+96,card[2],23,13,C.muted,19);
    if (i<3) { p.line(x+w+3,y+108,x+w+gap-3,y+108,C.teal,2); p.circle(x+w+gap-4,y+108,3,C.teal); }
  });
  p.rect(54,396,852,62,C.dark);
  p.text(76,412,'SAFETY BOUNDARY',11,'#8DE1C7',true);
  p.para(218,409,'The prototype does not diagnose, prescribe, change a dose, or infer timing. The optional AI route may only return an exact quote from the approved text.',87,13,C.white,18);
  p.footer(3); pages.push(p.ops.join('\n'));
}

// 4. Dependencies and graceful fallback.
{
  const p = page();
  p.label(54,42,'03 / What it depends on');
  p.text(54,67,'Voice where supported. A safe fallback everywhere.',27,C.ink,true);
  const blocks = [
    ['Prototype runtime','Node.js 22 + Express. The prepared local-demo Compose profile maps port 3000.'],
    ['Speech interface','Browser SpeechRecognition and SpeechSynthesis where available; microphone permission and device/browser support vary.'],
    ['Optional clinic data','Supabase Auth, Postgres and private Storage for hosted staging. Not needed for the key-free demo.'],
    ['Optional extraction / answers','Configured OCR and AI provider credentials. Without them, OCR shows unavailable and voice questions route to the clinic.'],
  ];
  blocks.forEach((b,i) => {
    const col = i%2, row = Math.floor(i/2); const x = 54 + col*438, y = 130 + row*140;
    p.rect(x,y,408,116,C.white,C.line); p.label(x+18,y+16,b[0]); p.para(x+18,y+43,b[1],51,13,C.muted,18);
  });
  p.rect(54,424,852,48,C.soft);
  p.text(72,437,'COST / FAILURE PLAN',10,C.green,true);
  p.para(212,434,'Provider costs depend on vendor and usage; no price is estimated. If speech or AI fails, typed input and clinic follow-up remain; OCR is unavailable without a configured provider.',94,11.5,C.ink,15);
  p.footer(4); pages.push(p.ops.join('\n'));
}

// 5. Launch and validation plan.
{
  const p = page();
  p.label(54,42,'04 / Launch plan');
  p.text(54,67,'Prove safety and usefulness before scale',29,C.ink,true);
  p.text(56,108,'Planning assumption only: 1 clinic and 10-20 volunteers; no pilot has been run.',12,C.muted);
  const steps = [
    ['DISCOVER','1 clinic','Co-design the instruction and escalation flow with clinicians and patients.'],
    ['PILOT','10-20 volunteers','A proposed, small usability cohort after privacy, consent, and clinical review.'],
    ['IMPROVE','Measure the journey','Track successful link opens, completed listening, clarification response time, and speech fallback use.'],
    ['EXPAND','Only after gates pass','Add languages and clinics only after device tests, security review, and operational support.'],
  ];
  steps.forEach((s,i) => {
    const x = 54 + i*219;
    p.circle(x+18,154,17,[C.green,C.teal,'#E6B65F','#77A9D5'][i]);
    p.text(x+12,147,String(i+1),13,C.white,true);
    if (i<3) p.line(x+38,154,x+212,154,C.line,2);
    p.label(x,191,s[0]); p.text(x,217,s[1],18,C.ink,true); p.para(x,249,s[2],25,13,C.muted,19);
  });
  p.rect(54,382,852,80,C.white,C.line);
  p.label(74,400,'Before any real-patient use');
  p.para(74,424,'Complete qualified clinical, privacy, and security review. Validate access, retention, backups, incident response, and device voice support before using real patient data.',91,12,C.ink,16);
  p.footer(5); pages.push(p.ops.join('\n'));
}

// 6. Submission status and candid demo boundaries.
{
  const p = page(C.dark);
  p.label(54,42,'05 / Built for a working submission', '#8DE1C7');
  p.text(54,69,'One flow, made easy to verify.',32,C.white,true);
  p.para(56,122,'The repository contains an implemented, fictional clinic-to-patient demo path with clinician approval, expiring links, and clinic clarification. External speech and service integrations are not fully validated.',88,15,'#BED4CC',22);
  p.rect(56,220,406,225,'#183D36','#31534C');
  p.label(78,241,'Implemented in the repository', '#8DE1C7');
  p.text(78,274,'Key-free local demo path is configured',14,C.white);
  p.text(78,307,'Compose prepared; not run here (Docker unavailable)',12,C.white);
  p.text(78,340,'Automated suite: 25 tests passed',14,C.white);
  p.text(78,373,'Clinic question fallback exists without AI',14,C.white);
  p.text(78,406,'Fictional demo records only',14,C.white);
  p.rect(482,220,422,225,'#183D36','#31534C');
  p.label(504,241,'Not claimed as working', '#F1C77B');
  p.para(504,274,'AI provider answer, OCR, push reminders, Telugu-English accuracy, and physical-phone QR scan need independent validation. No production or medical-use claim.',48,15,C.white,27);
  p.text(56,467,'RUN: docker compose up --build  |  Open: http://localhost:3000',14,'#8DE1C7',true);
  p.footer(6,true); pages.push(p.ops.join('\n'));
}

function streamObject(stream) {
  const data = Buffer.from(stream, 'ascii');
  return Buffer.concat([Buffer.from(`<< /Length ${data.length} >>\nstream\n`, 'ascii'), data, Buffer.from('\nendstream', 'ascii')]);
}
function binaryStream(dictionary, data) {
  return Buffer.concat([Buffer.from(`<< ${dictionary} /Length ${data.length} >>\nstream\n`, 'ascii'), data, Buffer.from('\nendstream', 'ascii')]);
}

const objects = [];
const add = (value) => { objects.push(value); return objects.length; };
const catalogId = add('');
const pagesId = add('');
const fontRegular = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
const fontBold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
const sourceLogo = PNG.sync.read(fs.readFileSync(path.resolve(here, '../../public/logo.png')));
const crop = { x: 368, y: 105, width: 800, height: 800 };
if (sourceLogo.colorType !== 6 || crop.x + crop.width > sourceLogo.width || crop.y + crop.height > sourceLogo.height) {
  throw new Error('Expected the repository logo to be an RGBA PNG with the configured crop inside its bounds.');
}
const logoRgb = Buffer.alloc(crop.width * crop.height * 3);
const logoAlpha = Buffer.alloc(crop.width * crop.height);
for (let y = 0; y < crop.height; y += 1) {
  for (let x = 0; x < crop.width; x += 1) {
    const from = ((crop.y + y) * sourceLogo.width + crop.x + x) * 4;
    const pixel = y * crop.width + x;
    logoRgb[pixel * 3] = sourceLogo.data[from];
    logoRgb[pixel * 3 + 1] = sourceLogo.data[from + 1];
    logoRgb[pixel * 3 + 2] = sourceLogo.data[from + 2];
    logoAlpha[pixel] = sourceLogo.data[from + 3];
  }
}
const logoMaskId = add(binaryStream(`/Type /XObject /Subtype /Image /Width ${crop.width} /Height ${crop.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, deflateSync(logoAlpha)));
const logoId = add(binaryStream(`/Type /XObject /Subtype /Image /Width ${crop.width} /Height ${crop.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /SMask ${logoMaskId} 0 R`, deflateSync(logoRgb)));
const pageIds = [];
for (const stream of pages) {
  const streamId = add(streamObject(stream));
  const pageId = add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> /XObject << /Logo ${logoId} 0 R >> >> /Contents ${streamId} 0 R >>`);
  pageIds.push(pageId);
}
objects[catalogId-1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
objects[pagesId-1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

const chunks = [Buffer.from('%PDF-1.4\n% CareRecall submission deck\n', 'ascii')];
const offsets = [0];
let currentOffset = chunks[0].length;
objects.forEach((obj, index) => {
  const head = Buffer.from(`${index+1} 0 obj\n`, 'ascii');
  const body = Buffer.isBuffer(obj) ? obj : Buffer.from(obj, 'ascii');
  const tail = Buffer.from('\nendobj\n', 'ascii');
  offsets.push(currentOffset);
  chunks.push(head, body, tail); currentOffset += head.length + body.length + tail.length;
});
const xrefOffset = currentOffset;
const xref = [`xref\n0 ${objects.length+1}\n`, '0000000000 65535 f \n', ...offsets.slice(1).map((offset) => `${String(offset).padStart(10,'0')} 00000 n \n`)].join('');
chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length+1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`, 'ascii'));
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, Buffer.concat(chunks));
console.log(`Created ${output} (${pages.length} slides).`);
