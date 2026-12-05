// Minimaler PDF-Schreiber ohne Fremdpakete: Standardschriften Helvetica / Helvetica-Bold,
// WinAnsi-Kodierung (Umlaute, ß, €, Gedankenstrich), Text, Linien, gefüllte Rechtecke.

// Helvetica-Zeichenbreiten (AFM, 1/1000 em) für ASCII 32–126
const W = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const WB = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const EXTRA = { 'Ä': [667, 722], 'Ö': [778, 778], 'Ü': [722, 722], 'ä': [556, 556], 'ö': [556, 611], 'ü': [556, 611], 'ß': [611, 611], '–': [556, 556], '—': [1000, 1000], '…': [1000, 1000], '€': [556, 556], '„': [333, 500], '“': [333, 500], '−': [584, 584], '≠': [584, 584] };

// Unicode -> WinAnsi (cp1252) für die Zeichen 0x80–0x9F
const CP1252 = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
const SUBST = { '−': '-', '≠': '<>' };

export function textWidth(str, size, bold = false) {
  let w = 0;
  for (const ch of normalize(str)) {
    const c = ch.charCodeAt(0);
    if (c >= 32 && c <= 126) w += (bold ? WB : W)[c - 32];
    else if (EXTRA[ch]) w += EXTRA[ch][bold ? 1 : 0];
    else w += 556;
  }
  return (w * size) / 1000;
}

function normalize(str) {
  let s = String(str ?? '');
  for (const [k, v] of Object.entries(SUBST)) s = s.split(k).join(v);
  return s;
}

function encodeText(str) {
  let out = '';
  for (const ch of normalize(str)) {
    let code = ch.charCodeAt(0);
    if (CP1252[ch] !== undefined) code = CP1252[ch];
    else if (code > 0xff || (code >= 0x80 && code <= 0x9f)) code = 0x3f; // '?'
    if (code === 0x28 || code === 0x29 || code === 0x5c) out += '\\' + String.fromCharCode(code);
    else if (code < 32 || code > 126) out += '\\' + code.toString(8).padStart(3, '0');
    else out += String.fromCharCode(code);
  }
  return out;
}

/** Kürzt Text mit "…", bis er in maxWidth passt. */
export function fitText(str, size, maxWidth, bold = false) {
  let s = normalize(str);
  if (textWidth(s, size, bold) <= maxWidth) return s;
  while (s.length > 1 && textWidth(s + '…', size, bold) > maxWidth) s = s.slice(0, -1);
  return s + '…';
}

/** Bricht Text in Zeilen um, die in maxWidth passen. */
export function wrapText(str, size, maxWidth, bold = false) {
  const lines = [];
  for (const para of normalize(str).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const test = line ? `${line} ${word}` : word;
      if (textWidth(test, size, bold) <= maxWidth || !line) line = test;
      else { lines.push(line); line = word; }
    }
    lines.push(line);
  }
  return lines;
}

const n = (v) => (Math.round(v * 100) / 100).toString();

export class PdfDocument {
  constructor({ width = 841.89, height = 595.28, title = '', author = '' } = {}) {
    this.width = width;
    this.height = height;
    this.title = title;
    this.author = author;
    this.pages = [];
    this.ops = null;
  }

  addPage() {
    this.ops = [];
    this.pages.push(this.ops);
    return this.pages.length;
  }

  text(x, y, str, { size = 9, bold = false, gray = 0, align = 'left', width } = {}) {
    let tx = x;
    if (align !== 'left' && width) {
      const w = textWidth(str, size, bold);
      tx = align === 'right' ? x + width - w : x + (width - w) / 2;
    }
    this.ops.push(`BT ${n(gray)} g /${bold ? 'F2' : 'F1'} ${n(size)} Tf ${n(tx)} ${n(y)} Td (${encodeText(str)}) Tj ET`);
  }

  line(x1, y1, x2, y2, { width = 0.5, gray = 0 } = {}) {
    this.ops.push(`${n(gray)} G ${n(width)} w ${n(x1)} ${n(y1)} m ${n(x2)} ${n(y2)} l S`);
  }

  fillRect(x, y, w, h, gray = 0.9) {
    this.ops.push(`${n(gray)} g ${n(x)} ${n(y)} ${n(w)} ${n(h)} re f`);
  }

  toBuffer() {
    const objects = [];
    const add = (body) => { objects.push(body); return objects.length; };
    const catalogId = add(null);
    const pagesId = add(null);
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const pageIds = [];
    for (const ops of this.pages) {
      const stream = ops.join('\n');
      const contentId = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${n(this.width)} ${n(this.height)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${contentId} 0 R >>`));
    }
    objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
    const d = new Date();
    const p2 = (v) => String(v).padStart(2, '0');
    const pdfDate = `D:${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
    const infoId = add(`<< /Title (${encodeText(this.title)}) /Author (${encodeText(this.author)}) /Producer (vonnebrink timebutler-monatsbericht) /CreationDate (${pdfDate}) >>`);

    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets = [];
    objects.forEach((body, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
