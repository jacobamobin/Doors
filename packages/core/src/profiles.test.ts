import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { classifyLink, parseDevpostProfilePage, parseGithubProfile, parseLinkedInMarkdown, parseLinkedInProfile, roleLine } from './profiles';

const fx = (f: string) => readFileSync(new URL(`./__fixtures__/social/${f}`, import.meta.url), 'utf8');

describe('profile links', () => {
  it('classifies links by platform with the handle or slug', () => {
    expect(classifyLink('https://www.linkedin.com/in/Sam-Rivera-Dev/?trk=x')).toEqual({ platform: 'linkedin', handle: 'sam-rivera-dev', url: 'https://www.linkedin.com/in/sam-rivera-dev/' });
    expect(classifyLink('https://twitter.com/SamRiv')).toMatchObject({ platform: 'x', handle: 'samriv' });
    expect(classifyLink('instagram.com/sam.codes')).toMatchObject({ platform: 'instagram', handle: 'sam.codes' });
    expect(classifyLink('https://linktr.ee/sam')).toMatchObject({ platform: 'site', handle: null });
    expect(classifyLink('https://www.linkedin.com/company/acme')).toBeNull();
  });
});

describe('Devpost profile page', () => {
  it('reads name, bio, location, links, skills and hackathon count', () => {
    const p = parseDevpostProfilePage(fx('devpost-profile.html'))!;
    expect(p.name).toBe('Sam Rivera');
    expect(p.bio).toBe('Robotics and coffee');
    expect(p.location).toBe('Toronto, Ontario, Canada');
    expect(p.links.map((l) => [l.platform, l.handle])).toEqual([['site', null], ['github', 'samriv'], ['linkedin', 'sam-rivera-dev']]);
    expect(p.skills).toContain('java');
    expect(typeof p.hackathons).toBe('number');
  });
  it('returns null for a page that is not a profile', () => {
    expect(parseDevpostProfilePage('<html><body>Not found</body></html>')).toBeNull();
  });
});

describe('GitHub profile page', () => {
  it('reads bio, organisation, location, website and listed social accounts', () => {
    const p = parseGithubProfile(fx('github-profile.html'))!;
    expect(p.bio).toBe('cs student · robotics · hackathons');
    expect(p.company).toBe('Example University');
    expect(p.location).toBe('Toronto');
    expect(p.links.map((l) => [l.platform, l.handle])).toEqual([['site', null], ['x', 'samriv_dev'], ['linkedin', 'sam-rivera-dev']]);
  });
});

describe('LinkedIn', () => {
  const md = `# Sam Rivera\n\n**Builder | Example U CS**\n\n- **Location**: Toronto, Ontario, Canada (CA)\n\n## About\n\nI build robots.\n\n## Contact details\n\n- [LinkedIn](https://www.linkedin.com/in/sam-rivera-dev) (sam-rivera-dev)\n\n## Employment History\n\n### [Acme](https://www.linkedin.com/company/acme)\n\n- 2026-06-01 - now: Fellow\n\n### [Robo Inc](https://www.linkedin.com/company/robo)\n\n- 2026-05-01 - now: Software Engineer\n- 2025-01-01 - 2026-04-01: Intern\n\n## Current Organization: [Robo Inc](https://www.linkedin.com/company/robo)\n\n## Education\n\n- Example High: Diploma (2015-09-01 - 2019-06-01)\n- Example University: BSc (2022-09-01 - 2027-07-01)\n\n## Skills\n\nC++, Robotics`;
  it('reads headline, current role, school, location and about from the hosted scrape, never contact details', () => {
    const p = parseLinkedInMarkdown(md)!;
    expect(p).toMatchObject({ name: 'Sam Rivera', headline: 'Builder | Example U CS', location: 'Toronto, Ontario, Canada', company: 'Robo Inc', jobTitle: 'Software Engineer', school: 'Example University', bio: 'I build robots.' });
    expect(roleLine(p)).toBe('Software Engineer at Robo Inc');
  });
  it('reads the logged-out page JSON-LD when there is one, and nothing behind the auth wall', () => {
    const html = `<meta property="og:title" content="Sam Rivera - Software Engineer at Robo | LinkedIn"><script type="application/ld+json">{"@graph":[{"@type":"Person","name":"Sam Rivera","jobTitle":["Software Engineer"],"worksFor":[{"name":"Robo Inc"}],"alumniOf":[{"@type":"EducationalOrganization","name":"Example University"}],"address":{"addressLocality":"Toronto","addressCountry":"CA"}}]}</script>`;
    expect(parseLinkedInProfile(html)).toMatchObject({ name: 'Sam Rivera', company: 'Robo Inc', jobTitle: 'Software Engineer', school: 'Example University', location: 'Toronto, CA', headline: 'Software Engineer at Robo' });
    expect(parseLinkedInProfile('<html>authwall</html>')).toBeNull();
  });
});
