// The resume lookup of version A, with the bug that Sendoff really had from 12 to 22 December 2026.
function run(input, data) {
  const direct = data.snippets[input.topic.toLowerCase()];
  return {
    candidate: data.name,
    school: data.school,
    topic: input.topic,
    snippets: direct && direct.length > 0 ? direct : (data.snippets.general ?? []),
  };
}
