import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mockUrl = pathToFileURL(path.resolve(__dirname, 'electron-mock.mjs')).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'electron') {
    return { url: mockUrl, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
