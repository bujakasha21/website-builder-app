/** A PDF stream object: `dict` entries (without << >>) plus /Length, and its content. */
export const stream = (dict: string, content: string): string =>
  `<< ${dict} /Length ${content.length} >>\nstream\n${content}\nendstream`;

/**
 * A one-page PDF (595 × 842 pt) whose content stream is `content`, with a correct xref table. `resources` is the page's
 * resource dictionary body; `objects` are added as objects 5, 6, … (refer to them as `5 0 R`, …); `catalog` adds
 * entries to the catalog (e.g. /OCProperties).
 */
export function pdfOf(content: string, o: { resources?: string; objects?: string[]; catalog?: string } = {}): Uint8Array {
  const objs = [
    `<< /Type /Catalog /Pages 2 0 R ${o.catalog ?? ""} >>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << ${o.resources ?? ""} >> >>`,
    stream("", content),
    ...(o.objects ?? []),
  ];
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((ob, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${ob}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((x) => `${String(x).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}
