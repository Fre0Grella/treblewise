import { fireEvent, screen } from '@testing-library/vue';
import { expect, it, vi } from 'vitest';

import { usePlayersStore, useSettingsStore } from '@/store/stores.js';
import { renderAt } from '../support/renderAt.js';

it('changes the same settings as a match does, and loads a backup', async () => {
  await renderAt('/settings');
  await fireEvent.click(screen.getByRole('radio', { name: /keypad/i }));
  expect(useSettingsStore().settings.entryMode).toBe('keypad');
  await fireEvent.click(screen.getByRole('switch', { name: /^camera/i }));
  expect(useSettingsStore().settings.keepFrames).toBe(true);

  await fireEvent.change(screen.getByRole('slider', { name: /caller volume/i }), { target: { value: '0.5' } });
  expect(useSettingsStore().settings.callerVolume).toBe(0.5);

  const file = new File(['not a backup'], 'x.json');
  await fireEvent.change(screen.getByLabelText(/load a file/i), { target: { files: [file] } });
  await vi.waitFor(() => expect(screen.getByRole('status').textContent).not.toBe(''));
  expect(usePlayersStore().profiles).toEqual([]);
});
