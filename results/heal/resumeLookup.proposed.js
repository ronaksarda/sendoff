// Written by gemini-3.5-flash. Not used by the agent until a person reviews and copies it.
// Trace: e21c707e6ba24db081590bc45bb369d1
function lookupResume(topic, snippets) {
  const allTopics = Object.keys(snippets || {});
  const trimmedTopic = (topic || '').trim();

  // Rule 1: Exact topic name (any letter case)
  for (const key of allTopics) {
    if (key.toLowerCase() === trimmedTopic.toLowerCase()) {
      return {
        matched: true,
        facts: snippets[key] || []
      };
    }
  }

  // Rule 2: Word extraction helper
  const stopWords = new Set(['and', 'the', 'for', 'with', 'from', 'using']);
  const getWords = (str) => {
    if (!str) return new Set();
    const words = str
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !stopWords.has(w));
    return new Set(words);
  };

  const topicWords = getWords(trimmedTopic);
  const matchedFacts = [];

  // Rule 3: Compare whole words
  for (const key of allTopics) {
    const isGeneral = key.toLowerCase() === 'general';
    const keyWords = isGeneral ? new Set() : getWords(key);

    let keyMatches = false;
    for (const w of keyWords) {
      if (topicWords.has(w)) {
        keyMatches = true;
        break;
      }
    }

    const facts = snippets[key] || [];
    for (const fact of facts) {
      if (keyMatches) {
        matchedFacts.push(fact);
      } else {
        const factWords = getWords(fact);
        let factMatches = false;
        for (const w of factWords) {
          if (topicWords.has(w)) {
            factMatches = true;
            break;
          }
        }
        if (factMatches) {
          matchedFacts.push(fact);
        }
      }
    }
  }

  // Rule 4 & 5: Return result object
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
