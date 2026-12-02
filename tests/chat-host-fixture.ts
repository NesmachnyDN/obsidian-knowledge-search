import assert from 'node:assert/strict';
import { createServer } from 'node:http';

export class TestElement {
  children: TestElement[] = [];
  textContent = '';
  value = '';
  type = '';
  placeholder = '';
  checked = false;
  disabled = false;
  hidden = false;
  open = false;
  className = '';
  attributes = new Map<string, string>();
  onclick?: () => void;
  oninput?: () => void;
  onchange?: () => void;
  ownerDocument = { createElement: (tag: string) => new TestElement(tag) };
  constructor(readonly tagName: string = 'section') {}
  appendChild(child: TestElement): TestElement {
    this.children.push(child);
    if (this.tagName === 'select' && this.children.length === 1) this.value = child.value;
    return child;
  }
  replaceChildren(...children: TestElement[]): void {
    this.children = children;
  }
  addClass(): void {}
  focus(): void {}
  setAttribute(key: string, value: string): void {
    this.attributes.set(key, value);
  }
  contains(el: TestElement): boolean {
    return this === el || this.children.some((child) => child.contains(el));
  }
  all(): TestElement[] {
    return [this, ...this.children.flatMap((child) => child.all())];
  }
  querySelectorAll(selector: string): TestElement[] {
    const type = selector.includes('password') ? 'password' : 'checkbox';
    return this.all().filter((el) => el.tagName === 'input' && el.type === type);
  }
}

export class HostPlugin {
  app: unknown;
  manifest = { id: 'oks-synthetic-evidence' };
  saved: unknown = null;
  loadData(): Promise<unknown> {
    return Promise.resolve(this.saved);
  }
  async saveData(value: unknown): Promise<void> {
    this.saved = value;
  }
  views = new Map<string, (leaf: unknown) => unknown>();
  registerView(type: string, factory: (leaf: unknown) => unknown): void {
    this.views.set(type, factory);
  }
  addRibbonIcon(): void {}
  addCommand(): void {}
  addSettingTab(): void {}
  registerEvent(): void {}
  register(_callback: () => void): void {}
}

export function createChatFixtureServer(onSend: () => void) {
  return createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      onSend();
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer fixture-token');
      const payload = JSON.parse(body) as {
        model: string;
        messages: { content: string }[];
      };
      const input = JSON.parse(payload.messages[1]!.content) as {
        question: string;
        passages: { id: number; text: string }[];
      };
      assert.equal(input.question, 'REQ-LIFE-1');
      assert.ok(input.passages.length > 0);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          model: payload.model,
          usage: { completion_tokens: 5 },
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  claims: [
                    {
                      kind: 'quotation',
                      text: 'REQ-LIFE-1',
                      citationIds: [0],
                    },
                  ],
                }),
              },
            },
          ],
        }),
      );
    });
  });
}
