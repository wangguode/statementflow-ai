/**
 * 浏览器端纯本地 PDF 文本提取器（基于 Mozilla pdfjs-dist）：
 * 按 Y 坐标容差分组 + X 坐标排序还原银行对账单真实表格行，
 * 无需将敏感财务 PDF 上传至第三方服务器即可完成解析。
 */
export async function extractTextFromPdfBytes(
  bytes: Uint8Array
): Promise<{ text: string; pages: number; textPages: number; unreadablePages: number[] }> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const loadingTask = pdfjs.getDocument({ data: bytes });
  const doc = await loadingTask.promise;

  const pages = doc.numPages;
  const pageTexts: string[] = [];
  const unreadablePages: number[] = [];

  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();

      const items = content.items
        .map((item) => {
          if (!("str" in item) || !item.str.trim()) return null;
          const transform = item.transform as number[];
          return {
            text: item.str,
            x: transform[4] ?? 0,
            y: transform[5] ?? 0,
          };
        })
        .filter((v): v is { text: string; x: number; y: number } => v !== null);

      // PDF 坐标系 Y 轴自底向上，按 Y 降序、同 Y 行内按 X 升序排列
      // Group by a fixed baseline first. A fuzzy Y comparator is not transitive.
      items.sort((a, b) => b.y - a.y);
      const rows: (typeof items)[] = [];
      for (const item of items) {
        const row = rows.at(-1);
        if (!row || row[0].y - item.y > 3) rows.push([item]);
        else row.push(item);
      }
      const lines = rows.map(row => row.sort((a, b) => a.x - b.x)
        .map(item => item.text).join(" ").replace(/\s+/g, " ").trim());
      // A selectable page number or column header over a scan is not a text layer.
      const body = lines.filter(line => !/^(?:(?:page\s*)?\d+(?:\s*(?:of|\/)\s*\d+)?|date\s+(?:description|details|transaction)\b.*)$/i.test(line));
      // Account IDs, date ranges and phone numbers survive on otherwise scanned pages.
      // Require a monetary figure (including a split row's amount), not just any digit.
      const figure = /(?:^|[^\d./])\d[\d,]*[.,]\d{2}(?![\d./])/;
      // Keep a date + description at the page break: the amount may be on the next page.
      const splitRow = /^(?:\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)\s+[A-Za-z]/;
      if (!body.some(line => figure.test(line)) && !splitRow.test(body.at(-1) ?? "")) {
        unreadablePages.push(pageNum);
      }
      else pageTexts.push([...(pages > 1 ? [`--- PDF page ${pageNum} ---`] : []), ...lines].join("\n"));
      page.cleanup();
    }
  } finally {
    await loadingTask.destroy();
  }

  return {
    text: pageTexts.join("\n"),
    pages,
    textPages: pageTexts.length,
    unreadablePages,
  };
}

/**
 * 当检测到扫描件 PDF（无可选中文本层）时，在浏览器本地将前 N 页渲染为 JPEG Data URL，
 * 供边缘多模态视觉模型进行高精度表格 OCR 提取。
 */
export async function renderPdfPagesToJpegDataUrls(
  bytes: Uint8Array,
  maxPages = 4
): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const loadingTask = pdfjs.getDocument({ data: bytes });
  const doc = await loadingTask.promise;
  const images: string[] = [];

  try {
    const limit = Math.min(doc.numPages, maxPages);
    for (let pageNum = 1; pageNum <= limit; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;

      await page.render({
        canvas,
        canvasContext: ctx,
        viewport,
      }).promise;

      images.push(canvas.toDataURL("image/jpeg", 0.82));
    }
  } finally {
    await loadingTask.destroy();
  }

  return images;
}

export function missingPageNotice(pages: number[]): string {
  if (!pages.length) return "";
  const list = pages.slice(0, 6).join(", ") + (pages.length > 6 ? "…" : "");
  return `No readable figures on ${pages.length === 1 ? "page" : "pages"} ${list}. `;
}
