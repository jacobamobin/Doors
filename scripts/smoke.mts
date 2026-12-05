
import { z, extract, frontier, fetchPage, searchWeb } from '../packages/core/src/index';
const r = await extract(z.object({ people: z.array(z.object({ name: z.string(), role: z.string().nullable() })) }), 'List the people and their roles.', 'Maya Chen is the events manager at Stan. Priya Rao volunteers.');
console.log('extract', JSON.stringify(r));
const f = await frontier().chat.completions.create({ model: process.env.OPENROUTER_MODEL!, messages: [{ role: 'user', content: 'Say ok' }], max_tokens: 8 });
console.log('frontier', f.choices[0].message.content);
const p = await fetchPage('https://devpost.com/jacobamobin');
const p2 = await fetchPage('https://devpost.com/jacobamobin');
console.log('page', p.title, p.html.length, p.markdown.length, p2 === p || p2.html === p.html);
console.log('search', (await searchWeb('site:devpost.com "Jacob Mobin"', 3)).map((h) => h.url));
process.exit(0);
