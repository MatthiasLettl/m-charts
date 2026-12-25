/** Colors comments, strings and keywords, which is all that short examples need. */
export function Code({ source }: { source: string }) {
  return source.split(/(\/\/.*|'[^']*'|\b(?:import|from|const|await|for|let|new|if|return)\b)/u).map((part, index) => {
    if (index % 2 === 0) return part;
    const className = part.startsWith('//') ? 'text-muted-foreground' : part.startsWith("'") ? 'text-code-string' : 'text-code-keyword';
    return <span className={className} key={index}>{part}</span>;
  });
}
