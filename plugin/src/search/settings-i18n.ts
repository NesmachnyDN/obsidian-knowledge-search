/** Presentation-only settings translations. English is the canonical fallback.
 * Keep identifiers, persisted values and raw diagnostic codes untranslated.
 */
import type { AdvancedHealth } from '../advanced/health';
import type { IngestionStatus } from '../advanced/manager';
import type { RetrievalStatus } from '../advanced/retrieval-manager';
import type { SearchResponse } from '../standalone/contracts';
import type { EngineState } from '../standalone/engine';

// Every runtime state rendered by Settings must have a catalog entry.
// Protocol identifiers and diagnostic codes are not display states.
export type SettingsDisplayState =
  | EngineState['status']
  | AdvancedHealth['status']
  | AdvancedHealth['profile']
  | IngestionStatus['status']
  | RetrievalStatus['status']
  | RetrievalStatus['lexical']
  | RetrievalStatus['dense']
  | SearchResponse['status']
  | SearchResponse['requestedMode']
  | SearchResponse['executedMode'];

export type SettingsLocale = 'en' | 'ru';

export function settingsLocale(language: string): SettingsLocale {
  return /^ru(?:-|$)/i.test(language.trim().replace(/_/g, '-')) ? 'ru' : 'en';
}

const russian: Readonly<Record<string, string>> = {
  'Native document text search': 'Полнотекстовый поиск по документам',
  'Optional local PDF/DOCX text in the same lexical search. Scan OCR unavailable; AI and legacy ingestion are not admitted together with this mode.':
    'Локальный поиск по тексту PDF/DOCX в общем индексе. OCR сканов недоступен; режим несовместим с ИИ и прежней обработкой документов.',
  'Native document runtime': 'Локальная среда обработки документов',
  'Configure native document search': 'Настроить поиск по документам',
  'Enable native document search after Save': 'Включить поиск по документам после сохранения',
  'Extraction script (document_extraction.py)': 'Скрипт извлечения (document_extraction.py)',
  'Native document setup draft': 'Настройки поиска по документам',
  'Use an existing trusted local runtime and disable legacy ingestion first.':
    'Укажите существующую доверенную локальную среду и отключите прежнюю обработку документов.',

  'Read-only processing policy': 'Политика обработки без изменения заметок',
  'Read-only policy configured. Provider authorization is separate.':
    'Политика настроена. Допуск провайдера проверяется отдельно.',
  'Read-only policy not configured.': 'Политика обработки без изменения заметок не настроена.',
  'Saving replaces legacy marking rules. No automatic migration, note writes, lifecycle enrollment or provider authorization.':
    'Сохранение заменяет прежние правила маркировки. Без автоматической миграции, записи заметок, регистрации жизненного цикла или допуска провайдера.',
  'Effective policy (JSON)': 'Политика обработки (JSON)',
  'Verified absent is denied by default. Private and restrictive rules override eligible. Unknown origin denies origin-dependent rules.':
    'Подтверждённое отсутствие метки по умолчанию запрещает обработку. Private и ограничительные правила имеют приоритет. Неизвестное происхождение блокирует правила, зависящие от него.',
  'Invalid or unavailable effective policy.': 'Некорректная или недоступная политика обработки.',
  'Decision: {decision}; reason: {reason}. No provider authorization.':
    'Решение: {decision}; причина: {reason}. Допуск провайдера не выдан.',
  Eligible: 'Допустимо по политике',
  Denied: 'Запрещено политикой',
  'Save read-only policy': 'Сохранить политику без изменения заметок',
  'Disable read-only policy': 'Отключить политику без изменения заметок',
  'Local knowledge graph': 'Локальный граф знаний',
  'Graph mapping state': 'Состояние конфигурации графа',
  'Graph mapping configured; readiness not verified.':
    'Конфигурация графа сохранена; готовность не проверена.',
  'Invalid graph mapping; graph disabled.': 'Некорректная конфигурация графа; граф отключён.',
  'Graph disabled.': 'Граф отключён.',
  'Graph mapping (JSON)': 'Конфигурация графа (JSON)',
  'Explicit local typed relations; no source changes, AI calls or automatic expansion.':
    'Явно заданные локальные типизированные связи; без изменения источников, обращений к ИИ или автоматического расширения поиска.',
  'Graph mapping actions': 'Действия с конфигурацией графа',
  'Save mapping': 'Сохранить конфигурацию',
  'Disable graph': 'Отключить граф',
  'Invalid graph mapping.': 'Некорректная конфигурация графа.',
  'marking-reason-existing-material': 'существующий материал',
  'marking-reason-explicit-private': 'явная метка private',
  'marking-reason-already-marked': 'метка уже установлена',
  'marking-reason-metadata-unresolved': 'метаданные не подтверждены',
  'marking-reason-lifecycle-unresolved': 'жизненный цикл не подтверждён',
  'marking-reason-source-mismatch': 'версия источника не совпадает',
  'marking-reason-provenance-unresolved': 'происхождение не подтверждено',
  'marking-reason-required-input-unresolved': 'нет необходимых данных правила',
  'marking-reason-default': 'действие по умолчанию',
  'marking-reason-rule': 'сработало правило',
  'marking-reason-invalid-config': 'некорректная конфигурация',
  'New-material processing rules': 'Правила обработки новых материалов',
  'Local dry run only. No note writes or provider authorization. Unknown lifecycle or provenance blocks external processing.':
    'Только локальная предварительная проверка. Без записи заметок и разрешения провайдеру. Неизвестное происхождение или жизненный цикл блокируют внешнюю обработку.',
  'Default marking action': 'Действие по умолчанию',
  'Leave absent': 'Не устанавливать метку',
  'Set external': 'Установить external',
  'Set private': 'Установить private',
  'Ordered rules (JSON)': 'Упорядоченные правила (JSON)',
  'Conditions: folderSegments, importChannel, type, template, tags, properties. Private overrides external.':
    'Условия: folderSegments, importChannel, type, template, tags, properties. Private имеет приоритет над external.',
  'Local rule actions': 'Действия с правилами',
  'Preview active note': 'Проверить активную заметку',
  'Invalid or unavailable marking rules.': 'Некорректные или недоступные правила маркировки.',
  'Checking local original…': 'Проверяется локальный оригинал…',
  'Action: {action}; reason: {reason}; marking gate blocked: {blocked}.':
    'Действие: {action}; причина: {reason}; маркировка блокирует обработку: {blocked}.',
  'Local preview unavailable.': 'Локальная проверка недоступна.',

  'Connection check': 'Проверка подключения',
  Check: 'Проверка',
  'One-check bearer token': 'Bearer-токен для одной проверки',
  'Used only for this test and never saved.':
    'Используется только для этой проверки и не сохраняется.',
  'Expected embedding dimension': 'Ожидаемая размерность эмбеддинга',
  'Required by the local adapter (1–4096); this test value is not saved.':
    'Требуется локальным адаптером (1–4096); тестовое значение не сохраняется.',
  'Enter an expected embedding dimension from 1 to 4096.':
    'Укажите ожидаемую размерность эмбеддинга от 1 до 4096.',
  'Checking connection…': 'Проверка выполняется…',
  'Check passed ({ms} ms). No search or disclosure authorization granted.':
    'Проверка выполнена успешно ({ms} мс). Разрешение на поиск или передачу данных не выдано.',
  'Check passed ({ms} ms); vector dimension: {dimension}. No index compatibility verified.':
    'Проверка выполнена успешно ({ms} мс); размерность вектора: {dimension}. Совместимость с индексом не проверена.',
  'Check failed ({ms} ms): {reason} ({code})': 'Ошибка проверки ({ms} мс): {reason} ({code})',
  'Cloud connection checks require a supported cloud adapter.':
    'Для проверки облачного подключения нужен поддерживаемый облачный адаптер.',
  'Reranker check unavailable until the actual runtime profile is accepted.':
    'Проверка реранкера недоступна до приёмки профиля реальной модели.',
  'Runs one synthetic request using the draft. No Vault content, saving or indexing. Provider charges may apply.':
    'Выполняется один синтетический запрос с текущими параметрами. Без содержимого хранилища, сохранения или индексации. Провайдер может взимать плату.',
  'Check the connection settings and embedding dimension.':
    'Проверьте параметры подключения и размерность эмбеддинга.',
  'This endpoint is not supported by the local HTTP adapter.':
    'Этот адрес не поддерживается локальным HTTP-адаптером.',
  'Authentication failed. Check the bearer token.': 'Ошибка авторизации. Проверьте bearer-токен.',
  'Access denied. Check provider permissions.': 'Доступ запрещён. Проверьте права у провайдера.',
  'Provider rate limit reached.': 'Достигнут лимит частоты запросов провайдера.',
  'A provider operation is already running or quota is exhausted.':
    'Операция уже выполняется или исчерпана квота провайдера.',
  'Provider did not respond within the configured timeout.':
    'Провайдер не ответил за заданное время.',
  'Connection failed. Check the API address and whether the service is running.':
    'Не удалось подключиться. Проверьте адрес API и запущен ли сервис.',
  'Provider returned a server error.': 'Провайдер вернул серверную ошибку.',
  'Provider returned a different model or revision.': 'Провайдер вернул другую модель или ревизию.',
  'Provider response is incompatible with the selected role or dimension.':
    'Ответ провайдера несовместим с выбранной ролью или размерностью.',
  'The test exceeds the configured input or response limits.':
    'Тест превышает заданные ограничения входных данных или ответа.',
  'Connection check cancelled.': 'Проверка подключения отменена.',
  'Connection check unavailable.': 'Проверка подключения недоступна.',
  Overview: 'Обзор',
  'Offline Markdown search': 'Автономный поиск по Markdown',
  'Optional AI capabilities': 'Дополнительные возможности ИИ',
  'Optional local capabilities': 'Дополнительные локальные возможности',
  'Search & scope': 'Поиск и область поиска',
  'Enable offline search': 'Включить автономный поиск',
  'Disable to stop indexing and clear results. Original notes remain untouched.':
    'Отключение останавливает индексацию и очищает результаты. Исходные заметки сохраняются.',
  'Pause indexing': 'Приостановить индексацию',
  'Resume to reconcile source changes. Evidence is always verified.':
    'При возобновлении изменения исходных файлов будут согласованы. Источники всегда проверяются.',
  'Enable typed Properties filters': 'Включить типизированные фильтры Properties',
  'Explicit typed filtering in the search view.':
    'Типизированная фильтрация доступна в окне поиска.',
  'Results per search': 'Результатов на запрос',
  'Whole number between 1 and 50. Applied only when Save is selected.':
    'Целое число от 1 до 50. Применяется только после сохранения.',
  'Results draft': 'Изменение числа результатов',
  Save: 'Сохранить',
  Cancel: 'Отмена',
  Documents: 'Документы',
  'Local document processing (optional)': 'Локальная обработка документов (необязательно)',
  'Markdown search never depends on Python, OCR or structured extraction. PDF/DOCX/OCR readiness is not claimed by turning on a preference.':
    'Поиск по Markdown не требует Python, OCR или структурного извлечения. Включение параметра не подтверждает готовность обработки PDF/DOCX/OCR.',
  'Last processing state': 'Последнее состояние обработки',
  'Processing setup': 'Параметры обработки',
  'Configure documents': 'Настроить обработку документов',
  'Enable local document ingestion after Save':
    'Включить локальную загрузку документов после сохранения',
  'PDF processing mode': 'Режим обработки PDF',
  'Explicit mode; no hidden OCR or structural fallback.':
    'Явный выбор режима; скрытого перехода на OCR или структурное извлечение нет.',
  'Native text PDF': 'Текстовый PDF',
  'OCR (RU/EN Tesseract)': 'OCR (Tesseract, русский/английский)',
  'Structured layout and tables': 'Структура и таблицы',
  'Structured + OCR': 'Структура + OCR',
  'Trusted local Python interpreter': 'Доверенный локальный интерпретатор Python',
  'Ingestion script (advanced_ingest.py)': 'Скрипт обработки (advanced_ingest.py)',
  'Pinned tokenizer snapshot': 'Зафиксированная версия токенизатора',
  'Local OCR language assets': 'Локальные языковые данные OCR',
  'Pinned structured extraction artifacts': 'Зафиксированные компоненты структурного извлечения',
  'Document setup draft': 'Настройки обработки документов',
  'Save setup': 'Сохранить настройки',
  'Process active source': 'Обработать активный источник',
  'Manual operation on the selected source only; no bulk indexing.':
    'Ручная обработка только выбранного источника, без массовой индексации.',
  'Ingest active document': 'Обработать активный документ',
  'Index & maintenance': 'Индекс и обслуживание',
  'Offline index': 'Автономный индекс',
  'Last verified basic search': 'Последний проверенный базовый поиск',
  'API dense index (selected Markdown corpus)':
    'Семантический API-индекс (выбранный набор Markdown)',
  'Legacy local BGE-M3 index (documents)': 'Унаследованный локальный индекс BGE-M3 (документы)',
  'Legacy document index operations': 'Операции с унаследованным индексом документов',
  'Local BGE-M3, active document only. These actions do not rebuild the API dense index. Verified previous generations remain protected by storage contracts.':
    'Локальный BGE-M3, только активный документ. Эти действия не перестраивают семантический API-индекс. Предыдущие проверенные поколения защищены правилами хранения.',
  'Index legacy source': 'Индексировать унаследованный источник',
  'Rebuild legacy source': 'Переиндексировать унаследованный источник',
  'Cancel legacy operation': 'Отменить операцию с унаследованным индексом',
  'Legacy document search': 'Унаследованный поиск по документам',
  'Local BGE-M3 document search, separate from the API dense / hybrid search in Standalone.':
    'Локальный поиск BGE-M3 по документам, независимый от семантического и гибридного API-поиска.',
  'Open legacy search': 'Открыть унаследованный поиск',
  'Refresh status': 'Обновить состояние',
  'Manually reread existing state; does not trigger indexing or network access.':
    'Перечитать текущее состояние без запуска индексации или сетевых запросов.',
  Refresh: 'Обновить',
  'Delete derived offline index': 'Удалить производный автономный индекс',
  'Only when offline indexing is disabled. Removes recognized host-private index files, never notes.':
    'Доступно только при отключённой автономной индексации. Удаляются только распознанные служебные файлы индекса, но не заметки.',
  'Clear derived files': 'Очистить производные файлы',
  'Confirm derived-index cleanup': 'Подтвердить очистку производного индекса',
  'Only recognized host-private index files will be deleted. Original Vault notes will not be touched. Indexing must remain disabled.':
    'Будут удалены только распознанные локальные служебные файлы индекса. Исходные заметки хранилища не затрагиваются. Индексация должна оставаться отключённой.',
  'Delete derived files': 'Удалить производные файлы',
  'Advanced diagnostics': 'Расширенная диагностика',
  'Health-only local backend': 'Локальный сервис проверки состояния',
  'Health readiness never implies AI, OCR or document readiness.':
    'Доступность сервиса проверки состояния не подтверждает готовность ИИ, OCR или обработки документов.',
  'Recheck health': 'Проверить состояние',
  'Backend setup': 'Настройки локального сервиса',
  'Configure local backend': 'Настроить локальный сервис',
  'Enable trusted local health backend after Save':
    'Включить доверенный локальный сервис после сохранения',
  'Backend profile': 'Профиль локального сервиса',
  None: 'Нет',
  'Trusted local stdio': 'Доверенный локальный stdio',
  'Trusted absolute Python executable': 'Доверенный абсолютный путь к Python',
  'Trusted absolute health entry': 'Доверенный абсолютный путь к проверке состояния',
  'Backend draft': 'Настройки локального сервиса',
  'Legacy synthetic probe (diagnostic only)':
    'Унаследованный синтетический тест (только диагностика)',
  'Synthetic fixtures only': 'Только синтетические тестовые данные',
  'Synthetic fixture only; no actual model verified.':
    'Только синтетические тестовые данные; реальная модель не проверена.',
  'Not part of basic search. This tool does not run automatically.':
    'Не относится к базовому поиску. Инструмент не запускается автоматически.',
  'Probe setup': 'Настройки теста',
  'Configure probe': 'Настроить тест',
  'Enable manual synthetic probe': 'Разрешить ручной синтетический тест',
  'Trusted Python executable': 'Доверенный исполняемый файл Python',
  'Trusted synthetic probe entry': 'Доверенный скрипт синтетического теста',
  'Probe draft': 'Настройки синтетического теста',
  'Settings view': 'Режим отображения настроек',
  Basic: 'Основной',
  Expert: 'Экспертный',
  'Basic/Expert changes the presentation only, not providers, permissions or index activity.':
    'Режим отображения влияет только на интерфейс, но не на провайдеров, разрешения или индексацию.',
  'AI capabilities (optional)': 'Возможности ИИ (необязательно)',
  'Configure each task independently. Preferences are not readiness or permission to disclose content. Connection-check credentials are temporary and never saved.':
    'Каждая задача настраивается отдельно. Сохранённые параметры не означают готовность или разрешение передавать данные. Учётные данные для проверки временные и не сохраняются.',
  'Semantic search · embeddings': 'Семантический поиск · эмбеддинги',
  'Improve result ranking · reranking': 'Улучшение ранжирования · реранкинг',
  'Evidence-based answers · LLM': 'Ответы по источникам · языковая модель',
  'Provider state': 'Состояние провайдера',
  'Current AI operation': 'Текущая операция ИИ',
  Connection: 'Подключение',
  Configure: 'Настроить',
  'Close editor': 'Закрыть редактор',
  editor: 'редактор',
  'Connection type': 'Тип подключения',
  'connection type': 'тип подключения',
  'Local API (loopback)': 'Локальный API (loopback)',
  'Cloud HTTPS (authorization required)': 'Облачный HTTPS (требуется разрешение)',
  'Local means literal 127.0.0.1 or [::1]; it is not automatically trusted or ready.':
    'Локальным считается только адрес 127.0.0.1 или [::1]. Такое подключение не считается автоматически доверенным или готовым.',
  'Cloud remains unauthorised without separate source-scoped approval. Saving an origin does not permit data egress.':
    'Облако недоступно без отдельного разрешения для конкретных источников. Сохранение адреса не разрешает передачу данных.',
  'API origin': 'Базовый адрес API',
  'Origin only; no path, token, query or credentials.':
    'Только базовый адрес, без пути, токена, параметров запроса и учётных данных.',
  'Model ID': 'Идентификатор модели',
  'Exact server model identity; no inferred default.':
    'Точный идентификатор модели на сервере; значение по умолчанию не подставляется.',
  'Model revision': 'Ревизия модели',
  'Explicit revision; do not guess a model version.':
    'Укажите точную ревизию модели, не предполагая её значение.',
  Required: 'Обязательно',
  'Timeout (ms, 100–30000)': 'Тайм-аут (мс, 100–30000)',
  'Maximum input (bytes, 1–65536)': 'Макс. объём ввода (байт, 1–65536)',
  'Maximum candidates (1–50)': 'Макс. число кандидатов (1–50)',
  'Maximum output tokens (1–4096)': 'Макс. число токенов ответа (1–4096)',
  'Changing the embedding connection/model identity changes the embedding space. Existing dense generations remain bound to their original space; a separately authorized, staged rebuild is required. No automatic indexing occurs.':
    'Изменение подключения или модели эмбеддингов меняет векторное пространство. Существующие поколения индекса остаются привязанными к прежнему пространству; требуется отдельно разрешённая поэтапная переиндексация. Автоматическая индексация не выполняется.',
  'Changing this role does not rebuild or replace the dense index.':
    'Изменение этой роли не перестраивает и не заменяет семантический индекс.',
  'Draft preferences': 'Черновик параметров',
  'Save connection': 'Сохранить подключение',
  'Cancel draft': 'Отменить изменения',
  'Disable role': 'Отключить роль',
  'Embedding space change': 'Изменение пространства эмбеддингов',
  'The existing dense generation is not compatible with a new model identity. No automatic rebuild will run. Preserve the previous verified generation until an explicit, staged rebuild is accepted.':
    'Текущее поколение семантического индекса несовместимо с новой моделью. Автоматической переиндексации не будет. Сохраните предыдущее проверенное поколение до подтверждения отдельной поэтапной переиндексации.',
  'Save preferences only': 'Сохранить только параметры',
  'Active assignment': 'Текущее назначение',
  'Cloud / not authorized': 'Облако / нет разрешения',
  'Local API / not verified': 'Локальный API / не проверен',
  Details: 'Подробнее',
  'Disabled · Not configured': 'Отключён · Не настроен',
  'Unavailable · Invalid saved preferences': 'Недоступен · Некорректные сохранённые параметры',
  'Configured / not verified · Permission required for each disclosed operation':
    'Настроен, но не проверен · Для каждой передачи данных требуется разрешение',
  '. Only an explicit connection check sends synthetic test data.':
    '. Только явная проверка соединения отправляет синтетические тестовые данные.',
  'No current verified operation. Authorization is required for the next operation.':
    'Нет текущей проверенной операции. Для следующей операции потребуется разрешение.',
  'Permission required: review and authorize the exact operation in Search.':
    'Требуется разрешение: проверьте и подтвердите операцию в поиске.',
  'Busy: preparing or executing the explicit operation.':
    'Выполняется подготовка или явно запрошенная операция.',
  'Completed: the last authorized operation succeeded. This is not a standing readiness or consent grant.':
    'Последняя разрешённая операция завершена успешно. Это не означает постоянную готовность или согласие.',
  'Failed or cancelled: {error}. Offline search remains separate.':
    'Ошибка или отмена: {error}. Автономный поиск работает независимо.',
  'Could not save. The unsaved draft is retained; retry or cancel.':
    'Не удалось сохранить. Несохранённые изменения сохранены: повторите попытку или отмените.',
  'Settings could not be saved. Your unsaved draft is retained.':
    'Не удалось сохранить настройки. Несохранённые изменения сохранены.',
  'Disable failed. Saved settings were not changed.':
    'Не удалось отключить роль. Сохранённые параметры не изменены.',
  'Ingestion refused or failed. Check diagnostics.':
    'Обработка отклонена или завершилась ошибкой. Проверьте диагностику.',
  'Index operation failed or was refused. Check diagnostics.':
    'Операция с индексом отклонена или завершилась ошибкой. Проверьте диагностику.',
  'OKS: cleanup refused or failed.': 'OKS: очистка отклонена или завершилась ошибкой.',
  'OKS: cleared {count} derived files.': 'OKS: удалено производных файлов: {count}.',
  'OKS: health check failed.': 'OKS: проверка состояния завершилась ошибкой.',
  'Enter a whole number from 1 to 50.': 'Введите целое число от 1 до 50.',
  'Path contains unsupported characters or exceeds 4096 characters.':
    'Путь содержит недопустимые символы или превышает 4096 символов.',
  'Choose the trusted local stdio profile.': 'Выберите доверенный локальный профиль stdio.',
  'Enter an absolute trusted Python executable path.':
    'Укажите абсолютный путь к доверенному исполняемому файлу Python.',
  'Enter an absolute trusted health entry path.':
    'Укажите абсолютный путь к доверенному скрипту проверки состояния.',
  'Enter an absolute trusted local path.': 'Укажите абсолютный доверенный локальный путь.',
  'The entry must end in /advanced_ingest.py.':
    'Путь к скрипту должен оканчиваться на /advanced_ingest.py.',
  'OCR requires an absolute tessdata directory.':
    'Для OCR требуется абсолютный путь к каталогу tessdata.',
  'Structured extraction requires an absolute artifacts directory.':
    'Для структурного извлечения требуется абсолютный путь к каталогу компонентов.',
  'Invalid or oversized path.': 'Некорректный или слишком длинный путь.',
  'A synthetic probe requires trusted absolute paths.':
    'Для синтетического теста необходимы доверенные абсолютные пути.',
  'Enter a positive whole number.': 'Введите положительное целое число.',
  'Use a canonical loopback origin or approved HTTPS origin, model/revision IDs, and bounded limits.':
    'Укажите канонический локальный адрес или разрешённый HTTPS, идентификатор и ревизию модели, а также допустимые ограничения.',
  'State not yet available. No AI service is required.':
    'Состояние пока неизвестно. Сервис ИИ не требуется.',
  'All optional AI roles are disabled. Basic search works without an API.':
    'Все дополнительные роли ИИ отключены. Базовый поиск работает без API.',
  'Configuration is not execution authorization.':
    'Настройка не означает разрешение на выполнение.',
  'configured, not verified': 'настроен, но не проверен',
  'invalid / unavailable': 'некорректен / недоступен',
  'Basic search works offline with no Python, API key, model or download. Other formats and AI operations require their own independently accepted capability.':
    'Базовый поиск работает автономно без Python, ключа API, модели или загрузки. Для других форматов и операций ИИ требуется отдельная подтверждённая возможность.',
  'Not proof of search readiness.': 'Это не подтверждает готовность поиска.',
  'Index state not available.': 'Состояние индекса недоступно.',
  'Counts are not an estimate of total Vault coverage.':
    'Эти значения не показывают степень охвата хранилища.',
  'No current search response. Requested and executed modes appear in search results.':
    'Нет актуального ответа поиска. Запрошенный и фактический режимы показаны в результатах.',
  'Provider disabled.': 'Провайдер отключён.',
  'Unavailable: invalid saved provider preferences.':
    'Недоступно: некорректные сохранённые параметры провайдера.',
  'Unavailable: cloud execution is not supported by the current local API pilot.':
    'Недоступно: текущая пилотная реализация локального API не поддерживает облачное выполнение.',
  'Local provider configured; not verified by preferences.':
    'Локальный провайдер настроен; параметры не подтверждают его готовность.',
  'Index readiness and coverage are not verified in Settings. Use Open Standalone search → Optional local API dense / hybrid search → Prepare explicit dense index rebuild. Select exact corpus paths and vector dimension, then authorize the operation. No automatic rebuild.':
    'Готовность и охват индекса не проверяются в настройках. В интерфейсе поиска (пока на английском): Open Standalone search → Optional local API dense / hybrid search → Prepare explicit dense index rebuild. Укажите точные пути набора документов и размерность вектора, затем подтвердите операцию. Автоматической переиндексации нет.',
  'Unavailable / not verified. This is not the API dense index.':
    'Недоступен / не проверен. Это не семантический API-индекс.',
  'This is not the API dense index.': 'Это не семантический API-индекс.',
  enabled: 'включён',
  disabled: 'отключён',
  paused: 'приостановлен',
  'not paused': 'не приостановлен',
  yes: 'да',
  no: 'нет',
  none: 'нет',
  unavailable: 'недоступен',
  ready: 'готов',
  initializing: 'инициализация',
  degraded: 'ограниченная работоспособность',
  ok: 'успешно',
  partial: 'частично обработано',
  empty: 'нет содержимого',
  unsupported: 'не поддерживается',
  indexed: 'проиндексировано',
  searching: 'выполняется поиск',
  idle: 'ожидание',
  failed: 'ошибка',
  running: 'выполняется',
  indexing: 'индексация',
  configured: 'настроен',
  embedding: 'эмбеддинги',
  reranking: 'реранкинг',
  generation: 'генерация',
  lexical: 'лексический',
  dense: 'семантический',
  hybrid: 'гибридный',
  invalid: 'некорректен',
  complete: 'завершён',
  cancelled: 'отменён',
  'not-ready': 'не готов',
  stopped: 'остановлен',
  busy: 'занят',
  'local-stdio': 'локальный stdio',
  text: 'текст',
  ocr: 'OCR',
  structured: 'структурный',
  'structured-ocr': 'структурный + OCR',
  'Status: {status}; {enabled}; {paused}; error: {error}.':
    'Состояние: {status}; {enabled}; {paused}; ошибка: {error}.',
  '{role}: {status}': '{role}: {status}',
  'Health-only backend: {backend}; document ingestion: {ingestion}; legacy synthetic probe: {probe}. Health and processing state do not imply AI readiness. Backend and probe setup: Expert.':
    'Локальная проверка состояния: {backend}; обработка документов: {ingestion}; унаследованный синтетический тест: {probe}. Состояние локальных сервисов не подтверждает готовность ИИ. Их настройки находятся в экспертном режиме.',
  'enabled; transport state: {status}': 'включён; состояние транспорта: {status}',
  'enabled; processing state: {status}': 'включена; состояние обработки: {status}',
  'enabled for manual use; not a running-state indicator':
    'включён для ручного запуска; не показывает состояние выполнения',
  '{status}; format: {format}; error: {error}. Not proof of search readiness.':
    '{status}; формат: {format}; ошибка: {error}. Это не подтверждает готовность поиска.',
  'Status: {status}; indexed sources: {sources}; records: {records}; busy: {busy}; warning: {warning}; error: {error}. Counts are not an estimate of total Vault coverage.':
    'Состояние: {status}; источников в индексе: {sources}; записей: {records}; занят: {busy}; предупреждение: {warning}; ошибка: {error}. Эти значения не показывают степень охвата хранилища.',
  'Requested: {requested}; executed: {executed}; result: {result}.':
    'Запрошено: {requested}; выполнено: {executed}; результат: {result}.',
  'State: {status}; lexical: {lexical}; dense: {dense}; indexed sources: {sources}; chunks: {chunks}; error: {error}. This is not the API dense index.':
    'Состояние: {status}; лексический: {lexical}; семантический: {dense}; источников: {sources}; фрагментов: {chunks}; ошибка: {error}. Это не семантический API-индекс.',
  'State: {status}; profile: {profile}; error: {error}. Health readiness never implies AI, OCR or document readiness.':
    'Состояние: {status}; профиль: {profile}; ошибка: {error}. Доступность проверки состояния не подтверждает готовность ИИ, OCR или обработки документов.',
} satisfies Record<SettingsDisplayState, string> & Record<string, string>;

export function translateSettings(source: string, language: string): string {
  return settingsLocale(language) === 'ru' && Object.hasOwn(russian, source)
    ? russian[source]!
    : source;
}

export function formatSettings(
  source: string,
  values: Record<string, string | number>,
  language: string,
): string {
  return translateSettings(source, language).replace(/\{([a-zA-Z]+)\}/g, (match, key: string) =>
    Object.hasOwn(values, key) ? String(values[key]) : match,
  );
}

export function localizeSettingsState(state: string | undefined, language: string): string {
  return translateSettings(state ?? 'none', language);
}
