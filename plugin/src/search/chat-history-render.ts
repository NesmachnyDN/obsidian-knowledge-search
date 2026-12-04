import type { CompletedChatTurn } from './controller';
import type { ChatDom } from './chat-layout';
import type { Translate } from './chat-presentation';

type HistoryActions = Readonly<{
  selectionCurrent(checkbox: HTMLInputElement): boolean;
  selectPrior(ids: string[]): void;
  tooManyPrior(): void;
  citationCurrent(id: string): boolean;
  openCitation(id: string, claimIndex: number, citationIndex: number): void;
}>;

export function renderChatHistory(
  root: HTMLElement,
  history: readonly CompletedChatTurn[],
  coverageById: ReadonlyMap<string, string>,
  ui: ChatDom,
  t: Translate,
  actions: HistoryActions,
): void {
  root.replaceChildren();
  const prior: HTMLInputElement[] = [];
  for (const turn of history) {
    const card = ui.add(root, 'article', '', 'oks-chat-turn');
    ui.add(card, 'h3', turn.question);
    const coverage = coverageById.get(turn.id);
    if (coverage) ui.add(card, 'p', coverage, 'oks-chat-coverage');
    const label = ui.add(
      card,
      'label',
      t(
        'Use this question in the next request (max 2)',
        'Учесть вопрос в следующем запросе (не более 2)',
      ),
    );
    const checkbox = ui.add(label, 'input');
    checkbox.type = 'checkbox';
    checkbox.value = turn.id;
    prior.push(checkbox);
    checkbox.onchange = () => {
      if (!actions.selectionCurrent(checkbox)) return;
      const ids = prior.filter((p) => p.checked).map((p) => p.value);
      if (ids.length > 2) {
        checkbox.checked = false;
        actions.tooManyPrior();
        return;
      }
      actions.selectPrior(ids);
      for (const p of prior) p.checked = ids.includes(p.value);
    };
    turn.claims.forEach((claim, claimIndex) => {
      ui.add(
        card,
        'p',
        claim.kind === 'quotation' ? t('Quotation', 'Цитата') : t('Inference', 'Вывод'),
      );
      ui.add(card, 'p', claim.text);
      claim.citations.forEach((citation, citationIndex) =>
        ui.button(
          card,
          citation.sourceId,
          () => actions.openCitation(turn.id, claimIndex, citationIndex),
          () => actions.citationCurrent(turn.id),
        ),
      );
    });
  }
}
