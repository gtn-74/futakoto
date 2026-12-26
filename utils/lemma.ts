// 活用形から辞書の見出し語の候補を出す(可能性の高い順)。
const IRREGULAR: Record<string, string[]> = {};
const add = (base: string, forms: string) => forms.split(' ').forEach((f) => { (IRREGULAR[f] ??= []).push(base); });
`be:am is are was were been being|have:has had having|do:does did done|go:goes went gone|say:said|get:got gotten|make:made|know:knew known|think:thought|take:took taken|see:saw seen|come:came|give:gave given|find:found|tell:told|feel:felt|become:became|leave:left|put:putting|mean:meant|keep:kept|begin:began begun|show:shown|hear:heard|run:ran|hold:held|bring:brought|write:wrote written|sit:sat|stand:stood|lose:lost|pay:paid|meet:met|lead:led|understand:understood|speak:spoke spoken|spend:spent|grow:grew grown|win:won|teach:taught|buy:bought|send:sent|build:built|fall:fell fallen|sell:sold|break:broke broken|drive:drove driven|eat:ate eaten|draw:drew drawn|choose:chose chosen|wear:wore worn|throw:threw thrown|catch:caught|fight:fought|sleep:slept|sing:sang sung|drink:drank drunk|swim:swam swum|fly:flew flown|forget:forgot forgotten|hide:hid hidden|steal:stole stolen|rise:rose risen|ride:rode ridden|shake:shook shaken|wake:woke woken|lie:lay lain lying|die:dying|tie:tying|seek:sought|shoot:shot|stick:stuck|strike:struck|swear:swore sworn|tear:tore torn|bite:bit bitten|blow:blew blown|freeze:froze frozen|hang:hung|ring:rang rung|dig:dug|feed:fed|flee:fled|bend:bent|lend:lent|deal:dealt|bind:bound|good:better best|bad:worse worst|child:children|man:men|woman:women|person:people|foot:feet|tooth:teeth|mouse:mice|life:lives|wife:wives|knife:knives|leaf:leaves|half:halves|self:selves|will:won't|can:can't|shall:shan't`
  .split('|').forEach((row) => { const i = row.indexOf(':'); add(row.slice(0, i), row.slice(i + 1)); });

export function candidates(raw: string): string[] {
  const w = raw.toLowerCase().replace(/’/g, "'");
  const out = [w];
  const push = (...xs: string[]) => xs.forEach((x) => { if (x.length > 1 && !out.includes(x)) out.push(x); });
  if (Object.hasOwn(IRREGULAR, w)) push(...IRREGULAR[w]!);
  const stem = w.replace(/n't$|'(s|re|ve|ll|d|m)$|'$/, '');
  if (stem !== w) { push(stem); if (Object.hasOwn(IRREGULAR, stem)) push(...IRREGULAR[stem]!); }
  const undouble = (s: string) => (/([b-df-hj-np-tv-z])\1$/.test(s) ? [s.slice(0, -1)] : []);
  const rules: [RegExp, (s: string) => string[]][] = [
    [/ies$/, (s) => [s + 'y', s + 'ie']], [/(?<=s|x|z|ch|sh|o)es$/, (s) => [s]], [/(?<!s)s$/, (s) => [s]],
    [/ied$/, (s) => [s + 'y']], [/ed$/, (s) => [...undouble(s), s, s + 'e']],
    [/ing$/, (s) => [...undouble(s), s, s + 'e']],
    [/iest$/, (s) => [s + 'y']], [/ier$/, (s) => [s + 'y']],
    [/est$/, (s) => [...undouble(s), s, s + 'e']], [/er$/, (s) => [...undouble(s), s, s + 'e']],
    [/ily$/, (s) => [s + 'y']], [/ly$/, (s) => [s]],
  ];
  for (const [re, fn] of rules) if (re.test(stem)) push(...fn(stem.replace(re, '')));
  return out;
}
