/** The lookup from version A. It is kept with its bug, because the comparison and the healing loop replay it. */
export function lookupResume(topic: string, snippets: Record<string, string[]>): string[] {
  const direct = snippets[topic.toLowerCase()];
  return direct && direct.length > 0 ? direct : (snippets.general ?? []);
}
