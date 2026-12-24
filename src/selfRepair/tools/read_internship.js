// Says if a job post offers an internship. "internal tools" or "3 years, internships count" is not an offer.
function run(input) {
  const INTERN = /\binterns?\b|\binternships?\b/i;
  const OFFER = /\b(?:summer|winter|spring|fall|autumn) internships?\b|\bhiring interns?\b|\binternships? (?:positions? |roles? )?(?:is|are) (?:also )?available\b|\binternship application\b/i;
  const [header = "", ...body] = input.post.split("¶");
  const parts = header
    .split("|")
    .slice(1)
    .map((s) => s.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 0 && s.length <= 90);
  return { internship: parts.some((s) => INTERN.test(s)) || OFFER.test(body.join(" ")) };
}
