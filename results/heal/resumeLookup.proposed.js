// Written by gemini-3.5-flash. Not used by the agent until a person reviews and copies it.
// Trace: 8044cfeb5c304decbafef061f1a832c2
function lookupResume(topic, snippets) {
  const allTopics = Object.keys(snippets || {});
  const normalizedTopic = (topic || "").trim();

  for (const key of allTopics) {
    if (key.toLowerCase() === normalizedTopic.toLowerCase()) {
      return {
        matched: true,
        facts: Array.from(snippets[key] || [])
      };
    }
  }

  const stopWords = new Set(["and", "the", "for", "with", "from", "using"]);

  function getWords(str) {
    if (typeof str !== "string") return [];
    return str
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(w => w.length >= 3 && !stopWords.has(w));
  }

  const topicWords = new Set(getWords(normalizedTopic));

  if (topicWords.size === 0) {
    return {
      matched: false,
      facts: [],
      topics: allTopics
    };
  }

  const matchedFacts = [];
  const seenFacts = new Set();

  for (const key of allTopics) {
    const isGeneral = key.toLowerCase() === "general";
    const keyWords = getWords(key);
    const keyMatches = !isGeneral && keyWords.some(w => topicWords.has(w));
    const facts = snippets[key] || [];

    for (const fact of facts) {
      if (seenFacts.has(fact)) continue;

      if (keyMatches) {
        matchedFacts.push(fact);
        seenFacts.add(fact);
      } else {
        const factWords = getWords(fact);
        if (factWords.some(w => topicWords.has(w))) {
          matchedFacts.push(fact);
          seenFacts.add(fact);
        }
      }
    }
  }

  if (matchedFacts.length > 0) {
    return {
      matched: true,
      facts: matchedFacts
    };
  }

  return {
    matched: false,
    facts: [],
    topics: allTopics
  };
}
