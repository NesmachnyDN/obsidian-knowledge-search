import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { BOUNDS, StandaloneError, validDocumentPath, validPath } from './contracts';
import { regularOriginal } from './source-stat';

type HintPort = Readonly<{
  root: string;
  attachments: boolean;
  checkScope(): void;
  requireScope(path: string): void;
  rootCheck(): Promise<void>;
}>;

/** Only called inside the reader's existing tracked physical I/O. */
export async function observeVersionHints(
  port: HintPort,
  paths: readonly string[],
): Promise<string[]> {
  try {
    port.checkScope();
    if (
      paths.length > BOUNDS.practicalSources ||
      !paths.every(port.attachments ? validDocumentPath : validPath)
    )
      throw new StandaloneError('SOURCE_REJECTED');
    for (const path of paths) port.requireScope(path);
    await port.rootCheck();
    const hints: string[] = [];
    // Limit outstanding lstat operations; do not read document contents here.
    for (let i = 0; i < paths.length; i += 16) {
      port.checkScope();
      const batch = paths.slice(i, i + 16);
      const values = await Promise.allSettled(
        batch.map(async (relative) => {
          port.requireScope(relative);
          let path = port.root;
          const components = relative.split('/');
          for (const component of components.slice(0, -1)) {
            path = join(path, component);
            port.checkScope();
            const directory = await lstat(path);
            if (!directory.isDirectory() || directory.isSymbolicLink())
              throw new StandaloneError('SOURCE_REJECTED');
          }
          path = join(path, components[components.length - 1]!);
          port.requireScope(relative);
          const info = await lstat(path, { bigint: true });
          if (!regularOriginal(info)) throw new StandaloneError('SOURCE_REJECTED');
          return JSON.stringify([
            relative,
            info.dev.toString(),
            info.ino.toString(),
            info.size.toString(),
            info.mtimeNs.toString(),
            info.ctimeNs.toString(),
          ]);
        }),
      );
      for (const [index, value] of values.entries()) {
        if (value.status === 'rejected') {
          port.checkScope();
          const relative = batch[index]!;
          if (!port.attachments || validPath(relative)) throw value.reason;
          port.requireScope(relative);
          hints.push(JSON.stringify([relative, 'attachment-unavailable']));
        } else hints.push(value.value);
      }
    }
    port.checkScope();
    await port.rootCheck();
    return hints;
  } finally {
    port.checkScope();
  }
}
