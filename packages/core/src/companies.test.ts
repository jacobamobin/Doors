import { describe, expect, test } from 'vitest';
import { domainOf, poiGroup, nameMatches, normCompany, NOT_A_COMPANY, roleFromTitle } from './companies';

describe('companies', () => {
  test('normalises names for exact matching', () => {
    expect(normCompany('Shopify Inc.')).toBe('shopify');
    expect(normCompany('The Royal Bank of Canada')).toBe('royal bank of');
    expect(normCompany('RBC Borealis')).toBe('rbc borealis');
    expect(normCompany('Amazon Web Services')).not.toBe(normCompany('Amazon'));
  });
  test('placeholders are not companies', () => { expect(NOT_A_COMPANY.test('Stealth Startup')).toBe(true); expect(NOT_A_COMPANY.test('Shopify')).toBe(false); });
  test('roles come from the stated title', () => {
    expect(roleFromTitle('Senior Technical Recruiter')).toBe('recruiter');
    expect(roleFromTitle('Co-founder & CEO')).toBe('founder');
    expect(roleFromTitle('Software Engineer Intern')).toBe('intern');
    expect(roleFromTitle(null)).toBe('other');
  });
  test('geocode results must carry the company name', () => {
    expect(nameMatches('Shopify', 'Shopify Toronto Office')).toBe(true);
    expect(nameMatches('Shopify', 'King Street West')).toBe(false);
  });
  test('poi groups and domains', () => {
    expect(poiGroup('software_development', 'services_and_business')).toBe('company');
    expect(poiGroup('coworking_space', 'services_and_business')).toBe('coworking');
    expect(poiGroup('college_university', 'education')).toBe('school');
    expect(poiGroup('dance_studio', 'education')).toBe('other');
    expect(poiGroup('coffee_shop', 'food_and_drink')).toBe('food');
    expect(poiGroup('event_venue', 'arts_and_entertainment')).toBe('venue');
    expect(domainOf('http://www.Shopify.com/ca')).toBe('shopify.com');
  });
});
