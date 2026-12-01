/** Normalize the additional, bounded flat YAML forms emitted by Obsidian and
 * ordinary YAML serializers for local Basic retrieval only. This is not a
 * general YAML interpreter or an AI policy proof. Keep the existing scalar
 * interpreter and fail closed on unsupported or ambiguous syntax. */
const KEY = /^([A-Za-z_][\w-]*):(?:[ \t]*(.*))?$/;
const ITEM = /^( *)- (.*)$/;
const SINGLE_QUOTED = /^'(?:[^']|'')*'$/u;
const PLAIN_START = /^(?:[-?:](?:\s|$)|[!&*{}\[\]#|>"'%@`])/u;

function foldScalar(first: string, continuation: readonly string[]): string | null {
  const start=first.trim();
  if(!continuation.length){
    if(start.startsWith("'"))return SINGLE_QUOTED.test(start)?start:null;
    if(start.startsWith('"')||start.startsWith('['))return start;
    return PLAIN_START.test(start)||/(?:^|\s)#/u.test(start)?null:start;
  }
  if(!start||continuation.some(line=>!line.trim()||line.includes('\t')))return null;
  const tail=continuation.map(line=>line.trim());
  const folded=[start,...tail].join(' ');
  if(start.startsWith("'")){
    // Only a genuinely open single-quoted scalar may continue. YAML folds
    // nonempty physical lines to spaces; doubled quotes are literal quotes.
    if(SINGLE_QUOTED.test(start)||!SINGLE_QUOTED.test(folded))return null;
    return JSON.stringify(folded.slice(1,-1).replace(/''/g,"'"));
  }
  // No block scalars, nested sequences/mappings, comments, aliases or tags.
  if(PLAIN_START.test(start)||tail.some(line=>PLAIN_START.test(line)&&!/^-(?: |$)/u.test(line))
    || /[\[\]{}&*!]|\0|(?:^|\s)#|:\s/u.test(folded))return null;
  return JSON.stringify(folded);
}

export function normalizeBasicFrontmatter(lines: readonly string[]): string[] | null {
  const output:string[]=[];
  for(let i=0;i<lines.length;){
    const match=KEY.exec(lines[i++]!);if(!match)return null;
    const key=match[1]!,raw=(match[2]??'').trim();
    const firstItem=!raw&&i<lines.length?ITEM.exec(lines[i]!):null;
    if(firstItem){
      const indent=firstItem[1]!.length;
      output.push(`${key}:`);
      while(i<lines.length&&!KEY.test(lines[i]!)){
        const item=ITEM.exec(lines[i++]!);
        if(!item||item[1]!.length!==indent)return null;
        const tail:string[]=[];
        while(i<lines.length&&!KEY.test(lines[i]!)){
          const next=ITEM.exec(lines[i]!);
          if(next){if(next[1]!.length!==indent)return null;break;}
          const line=lines[i]!;
          if(!line.trim()||line.length-line.trimStart().length<=indent)return null;
          tail.push(line);i++;
        }
        const scalar=foldScalar(item[2]!,tail);if(scalar===null)return null;
        output.push('  - '+scalar);
      }
    }else{
      const tail:string[]=[];
      while(i<lines.length&&!KEY.test(lines[i]!)){
        const line=lines[i++]!;
        if(!/^ +\S/.test(line))return null;
        tail.push(line);
      }
      const scalar=foldScalar(raw,tail);if(scalar===null)return null;
      output.push(`${key}: ${scalar}`);
    }
  }
  return output;
}
