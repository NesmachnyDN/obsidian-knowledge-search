import type { DraftResult } from './settings-draft';

/** Keep invalid and failed drafts open; close only on explicit cancel or successful commit. */
export function validatedSetupActions<T>(ports: {
  validate: () => DraftResult<T>;
  commit: (value: T) => Promise<boolean>;
  invalid: (message: string) => void;
  close: () => void;
}): { save: () => Promise<void>; cancel: () => void } {
  return {
    save: async () => {
      const result = ports.validate();
      if (!result.ok) {
        ports.invalid(result.message);
        return;
      }
      if (await ports.commit(result.value)) ports.close();
    },
    cancel: ports.close,
  };
}
