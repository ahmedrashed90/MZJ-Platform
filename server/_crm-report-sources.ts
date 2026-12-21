/**
 * A source appears once in the reports. Several stored codes can carry the same
 * visible name (for example "facebook" and "facebook_post" both read "فيسبوك"),
 * so the reports identify a source by that name, and the name is classified
 * digital/direct when any catalogued code carrying it is.
 */
export function unifyReportSources(
  items: any[],
  catalog: Array<{ code: string; name: string; report_group: string }>,
  label: (code: string, fallback: string) => string,
) {
  const groups = new Map<string, string>();
  for (const source of catalog) {
    if (source.report_group === "digital" || source.report_group === "direct") {
      const name = label(source.code, source.name);
      if (!groups.has(name)) groups.set(name, source.report_group);
    }
  }
  for (const item of items) {
    item.source_name = label(item.source_code, item.catalog_source_name || item.source_name);
    item.source_report_group = groups.get(item.source_name) || "other";
    delete item.catalog_source_name;
  }
}
