// Decide se o texto de um comentario "bate" com a palavra-chave de uma automacao.
function matches(automation, commentText) {
  const text = automation.case_sensitive ? commentText : commentText.toLowerCase();
  const keyword = automation.case_sensitive
    ? automation.keyword
    : automation.keyword.toLowerCase();

  switch (automation.match_type || "contains") {
    case "exact":
      return text.trim() === keyword.trim();
    case "starts_with":
      return text.trim().startsWith(keyword.trim());
    case "contains":
    default:
      return text.includes(keyword);
  }
}

module.exports = { matches };
