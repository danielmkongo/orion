/** Writes .xlsx files with native, editable Excel charts. Small on purpose: only what the export workbook needs. */
export const STYLE = { plain: 0, title: 1, head: 2, time: 3, dim: 4, wrap: 5, number: 6, strong: 7, day: 8, quiet: 9, quietTime: 10 } as const;
export type Cell = null | undefined | string | number | { v: string | number | null; s?: number; f?: string };
interface Range { x: string; y: string }
/** `dots` are readings with no neighbour, `shading` fills the times without a signal, and `words` name them. */
export interface Chart { scale?: { min: number; max: number; step: number }; dots?: Range; shading?: Range; words?: Range & { text: string[] }; title: string; color: string; x: string; y: string; from: number; to: number; at: { row: number; col?: number; w?: number; h?: number }; dateFormat: string }
export interface Sheet { name: string; hidden?: boolean; widths: number[]; rows: Cell[][]; frozen?: { rows: number; cols?: number }; filter?: string; charts?: Chart[]; scales?: string[]; merges?: string[]; heights?: Record<number, number> }

const xml = (s: unknown) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const column = (i: number): string => (i >= 26 ? column(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
export function sheetName(name: string, taken: Set<string>): string {
  const base = name.replace(/[[\]:*?/\\']/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31).trim() || 'Sheet';
  let out = base;
  for (let i = 2; taken.has(out.toLowerCase()); i++) out = `${base.slice(0, 31 - String(i).length - 1)} ${i}`;
  taken.add(out.toLowerCase());
  return out;
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PKG = 'http://schemas.openxmlformats.org/package/2006';

const STYLES = `${HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/><numFmt numFmtId="165" formatCode="ddd\\ d\\ mmm"/></numFmts>
<fonts count="5"><font><sz val="11"/><color rgb="FF0B0B0A"/><name val="Calibri"/></font><font><sz val="26"/><color rgb="FF0B0B0A"/><name val="Georgia"/></font><font><b/><sz val="11"/><color rgb="FF0B0B0A"/><name val="Calibri"/></font><font><sz val="11"/><color rgb="FF5E5C56"/><name val="Calibri"/></font><font><sz val="13"/><color rgb="FF0B0B0A"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEDEBE4"/></patternFill></fill></fills>
<borders count="2"><border/><border><left/><right/><top/><bottom style="thin"><color rgb="FF0B0B0A"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="11"><xf/><xf fontId="1" applyFont="1"/><xf fontId="2" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="164" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf><xf fontId="3" applyFont="1"/><xf fontId="4" applyFont="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="4" applyNumberFormat="1"/><xf fontId="2" applyFont="1"/><xf numFmtId="165" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf><xf fontId="3" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="3" fillId="2" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left"/></xf></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function sheetXml(s: Sheet, first: boolean): string {
  const cell = (c: Cell, r: number, i: number) => {
    if (c == null) return '';
    const o = typeof c === 'object' ? c : { v: c }, ref = `${column(i)}${r + 1}`, st = o.s ? ` s="${o.s}"` : '';
    if (o.v == null && !o.f) return o.s ? `<c r="${ref}"${st}/>` : '';
    const f = o.f ? `<f>${xml(o.f)}</f>` : '';
    if (typeof o.v === 'number') return Number.isFinite(o.v) ? `<c r="${ref}"${st}>${f}<v>${o.v}</v></c>` : '';
    return o.f ? `<c r="${ref}"${st} t="str">${f}<v>${xml(o.v)}</v></c>` : `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xml(String(o.v).slice(0, 32_000))}</t></is></c>`;
  };
  const { rows: fr = 0, cols: fc = 0 } = s.frozen ?? {};
  const pane = fr || fc ? `<pane${fc ? ` xSplit="${fc}"` : ''}${fr ? ` ySplit="${fr}"` : ''} topLeftCell="${column(fc)}${fr + 1}" activePane="${fr && fc ? 'bottomRight' : fr ? 'bottomLeft' : 'topRight'}" state="frozen"/>` : '';
  return `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${REL}"><sheetViews><sheetView${s.frozen ? '' : ' showGridLines="0"'}${first ? ' tabSelected="1"' : ''} workbookViewId="0">${pane}</sheetView></sheetViews>`
    + `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${s.rows.map((row, r) => `<row r="${r + 1}"${s.heights?.[r] ? ` ht="${s.heights[r]}" customHeight="1"` : ''}>${row.map((c, i) => cell(c, r, i)).join('')}</row>`).join('')}</sheetData>`
    + (s.filter ? `<autoFilter ref="${s.filter}"/>` : '')
    + (s.merges?.length ? `<mergeCells count="${s.merges.length}">${s.merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '')
    + (s.scales ?? []).map((ref, i) => `<conditionalFormatting sqref="${ref}"><cfRule type="colorScale" priority="${i + 1}"><colorScale><cfvo type="min"/><cfvo type="max"/><color rgb="FFFFF4EC"/><color rgb="FFF47230"/></colorScale></cfRule></conditionalFormatting>`).join('')
    + `<pageSetup orientation="landscape" fitToHeight="0"/>${s.charts?.length ? '<drawing r:id="rId1"/>' : ''}</worksheet>`;
}

function chartXml(c: Chart): string {
  const rgb = /^#[\da-f]{6}$/i.test(c.color) ? c.color.slice(1).toUpperCase() : 'F47230';
  const grey = (tag: string) => `<c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="${tag}"/></a:solidFill></a:ln></c:spPr>`;
  const small = '<c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr sz="900"><a:solidFill><a:srgbClr val="5E5C56"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-GB"/></a:p></c:txPr>';
  const values = (r: Range) => `<c:xVal><c:numRef><c:f>${xml(r.x)}</c:f></c:numRef></c:xVal><c:yVal><c:numRef><c:f>${xml(r.y)}</c:f></c:numRef></c:yVal><c:smooth val="0"/></c:ser>`;
  const series = (i: number, name: string, look: string) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:v>${xml(name)}</c:v></c:tx>${look}`;
  const noLine = '<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr>', noMark = '<c:marker><c:symbol val="none"/></c:marker>', fill = (v: string) => `<a:solidFill><a:srgbClr val="${v}"/></a:solidFill>`;
  const dots = c.dots ? series(1, `${c.title}, single readings`, `${noLine}<c:marker><c:symbol val="circle"/><c:size val="4"/><c:spPr>${fill(rgb)}<a:ln><a:noFill/></a:ln></c:spPr></c:marker>`) + values(c.dots) : '';
  // The zones have an axis of their own from 0 to 1, so they always fill the height and never move the scale of the readings.
  const flags = (on: number) => `<c:showLegendKey val="0"/><c:showVal val="${on}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/>`;
  const zones = c.shading ? `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${series(2, 'No signal', `<c:spPr><a:ln w="38100" cap="flat">${fill('EDEBE4')}<a:bevel/></a:ln></c:spPr>${noMark}`)}${values(c.shading)}`
    + (c.words ? series(3, 'No signal, words', `${noLine}${noMark}<c:dLbls>${c.words.text.map((t, i) => `<c:dLbl><c:idx val="${i}"/><c:tx><c:rich><a:bodyPr wrap="none"/><a:p><a:r><a:rPr lang="en-GB" sz="900">${fill('5E5C56')}</a:rPr><a:t>${xml(t)}</a:t></a:r></a:p></c:rich></c:tx><c:dLblPos val="ctr"/>${flags(1)}</c:dLbl>`).join('')}${flags(0)}</c:dLbls>`) + values(c.words) : '')
    + '<c:axId val="333"/><c:axId val="444"/></c:scatterChart>' : '';
  const zoneAxes = c.shading ? `<c:valAx><c:axId val="333"/><c:scaling><c:orientation val="minMax"/><c:max val="${c.to}"/><c:min val="${c.from}"/></c:scaling><c:delete val="1"/><c:axPos val="b"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="none"/><c:crossAx val="444"/><c:crosses val="autoZero"/><c:crossBetween val="midCat"/></c:valAx><c:valAx><c:axId val="444"/><c:scaling><c:orientation val="minMax"/><c:max val="1"/><c:min val="0"/></c:scaling><c:delete val="0"/><c:axPos val="r"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="none"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:crossAx val="333"/><c:crosses val="max"/><c:crossBetween val="midCat"/></c:valAx>` : '';
  return `${HEAD}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}"><c:roundedCorners val="0"/><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1200" b="1"/></a:pPr><a:r><a:rPr lang="en-GB" sz="1200" b="1"/><a:t>${xml(c.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>`
    + `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>${xml(c.title)}</c:v></c:tx><c:spPr><a:ln w="19050" cap="rnd"><a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker><c:xVal><c:numRef><c:f>${xml(c.x)}</c:f></c:numRef></c:xVal><c:yVal><c:numRef><c:f>${xml(c.y)}</c:f></c:numRef></c:yVal><c:smooth val="0"/></c:ser>${dots}<c:axId val="111"/><c:axId val="222"/></c:scatterChart>${zones}`
    + `<c:valAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/><c:max val="${c.to}"/><c:min val="${c.from}"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="${xml(c.dateFormat)}" sourceLinked="0"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>${grey('98948B')}${small}<c:crossAx val="222"/><c:crosses val="min"/><c:crossBetween val="midCat"/><c:majorUnit val="${(c.to - c.from) / 6}"/></c:valAx>`
    + `<c:valAx><c:axId val="222"/><c:scaling><c:orientation val="minMax"/>${c.scale ? `<c:max val="${c.scale.max}"/><c:min val="${c.scale.min}"/>` : ''}</c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines>${grey('E4E1D8')}</c:majorGridlines><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${small}<c:crossAx val="111"/><c:crosses val="min"/><c:crossBetween val="midCat"/>${c.scale ? `<c:majorUnit val="${c.scale.step}"/>` : ''}</c:valAx>${zoneAxes}</c:plotArea><c:plotVisOnly val="0"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr></c:chartSpace>`;
}

const drawingXml = (charts: Chart[]) => `${HEAD}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${charts.map((c, i) =>
  `<xdr:oneCellAnchor><xdr:from><xdr:col>${c.at.col ?? 0}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${c.at.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${(c.at.w ?? 940) * 9525}" cy="${(c.at.h ?? 280) * 9525}"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}" descr="${xml(c.title)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL}" r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`).join('')}</xdr:wsDr>`;
const rels = (list: Array<[string, string]>) => `${HEAD}<Relationships xmlns="${PKG}/relationships">${list.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

export async function workbook(sheets: Sheet[]): Promise<Blob> {
  const files: Array<[string, string]> = [], types: string[] = [];
  let charts = 0, drawings = 0;
  sheets.forEach((s, i) => {
    files.push([`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s, i === 0)]);
    types.push(`<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    if (!s.charts?.length) return;
    const d = ++drawings;
    files.push([`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, rels([['drawing', `../drawings/drawing${d}.xml`]])], [`xl/drawings/drawing${d}.xml`, drawingXml(s.charts)],
      [`xl/drawings/_rels/drawing${d}.xml.rels`, rels(s.charts.map((_, k) => ['chart', `../charts/chart${charts + k + 1}.xml`]))]);
    types.push(`<Override PartName="/xl/drawings/drawing${d}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
    for (const c of s.charts) {
      files.push([`xl/charts/chart${++charts}.xml`, chartXml(c)]);
      types.push(`<Override PartName="/xl/charts/chart${charts}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
    }
  });
  const filters = sheets.flatMap((s, i) => (s.filter ? [`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xml(s.name)}'!${s.filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName>`] : []));
  files.unshift(
    ['[Content_Types].xml', `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${types.join('')}</Types>`],
    ['_rels/.rels', rels([['officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`).join('')}</sheets>${filters.length ? `<definedNames>${filters.join('')}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', rels([...sheets.map((_, i): [string, string] => ['worksheet', `worksheets/sheet${i + 1}.xml`]), ['styles', 'styles.xml']])],
    ['xl/styles.xml', STYLES],
  );
  return new Blob(await zip(files), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/* ── zip ── */
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = (b: Uint8Array) => { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };

async function zip(files: Array<[string, string]>): Promise<ArrayBuffer[]> {
  const enc = new TextEncoder(), parts: Uint8Array[] = [], index: Uint8Array[] = [];
  let at = 0;
  for (const [name, content] of files) {
    const raw = enc.encode(content), id = enc.encode(name);
    let body: Uint8Array = raw, method = 0;
    try {
      body = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
      method = 8;
    } catch { /* an older browser: stored uncompressed, which every program also reads */ }
    const meta = new DataView(new ArrayBuffer(26));
    [[0, 20], [2, 0x0800], [4, method], [6, 0], [8, 0x5c21]].forEach(([o, v]) => meta.setUint16(o, v, true));
    [[10, crc32(raw)], [14, body.length], [18, raw.length]].forEach(([o, v]) => meta.setUint32(o, v, true));
    meta.setUint16(22, id.length, true);
    const m = new Uint8Array(meta.buffer);
    parts.push(Uint8Array.of(0x50, 0x4b, 3, 4), m, id, body);
    const tail = new DataView(new ArrayBuffer(14)); tail.setUint32(10, at, true);
    index.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), m, new Uint8Array(tail.buffer).slice(0), id);
    at += 4 + 26 + id.length + body.length;
  }
  // Central entries: signature, made-by, the shared 26 bytes, then comment length, disk, attributes and offset.
  const size = index.reduce((n, b) => n + b.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  return [...parts, ...index, new Uint8Array(end.buffer)].map(b => b.slice().buffer as ArrayBuffer);
}
