import { describe, expect, it } from 'vitest';

import { CONTRIBUTION_ID, newContributionId } from '../src/contribution.js';

describe('contribution IDs', () => {
  it('always match the pattern the Worker checks, and do not repeat', () => {
    const ids = Array.from({ length: 1000 }, newContributionId);
    for (const id of ids) expect(id).toMatch(CONTRIBUTION_ID);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
