import { describe, expect, it, vi } from 'vitest';

const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ country: 'IN', city: 'Raipur', postalCode: '492001', lat: null, lng: null, locationUpdatedAt: new Date(), name: 'Old Name', phone: null, ...data }));
vi.mock('@tradinjournal/db', () => ({ prisma: { user: { update } } }));
vi.mock('../../../lib/geocode.js', () => ({ geocodeLocation: vi.fn(async () => null) }));

const { toLocationDto, updateUserLocation } = await import('../location.service.js');
const base = { country: 'IN', city: 'Raipur', postalCode: '492001', lat: null, lng: null, locationUpdatedAt: null };

describe('location + contact details', () => {
  it('contactComplete needs both a name and a phone', () => {
    expect(toLocationDto({ ...base, name: 'Asha', phone: '+919876543210' })).toMatchObject({ complete: true, contactComplete: true });
    expect(toLocationDto({ ...base, name: 'Asha', phone: null }).contactComplete).toBe(false);
    expect(toLocationDto({ ...base, name: ' ', phone: '+919876543210' }).contactComplete).toBe(false);
  });

  it('the popup saves name and phone with the location', async () => {
    const dto = await updateUserLocation('u1', { country: 'IN', city: 'Raipur', postalCode: '492001', name: 'Asha Rao', phone: '+919876543210' });
    expect(update.mock.calls[0]![0].data).toMatchObject({ name: 'Asha Rao', phone: '+919876543210', city: 'Raipur' });
    expect(dto.contactComplete).toBe(true);
  });

  it('editing the location alone leaves name and phone as they were', async () => {
    update.mockClear();
    await updateUserLocation('u1', { country: 'IN', city: 'Durg', postalCode: '491001' });
    const data = update.mock.calls[0]![0].data;
    expect(data).not.toHaveProperty('name');
    expect(data).not.toHaveProperty('phone');
  });
});
