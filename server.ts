import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = 3000;
const ROOT_DIR = process.cwd();
const DB_PATH = path.join(ROOT_DIR, 'qureo_agent.db');
const KEY_SECRET_FILE = path.join(ROOT_DIR, '.local_secret.key');
const ALLOWED_QUREO_HOSTS = ['qureo.jp', 'qureo.education', 'qureo.tech'];

const VERIFIED_FREE_MODELS = [
  { id: 'meta-llama/llama-3.3-70b-instruct:free', name: 'Llama 3.3 70B Instruct (مجاني)', isFree: true },
  { id: 'google/gemma-2-9b-it:free', name: 'Gemma 2 9B IT (مجاني)', isFree: true },
  { id: 'qwen/qwen-2.5-coder-32b-instruct:free', name: 'Qwen 2.5 Coder 32B Instruct (مجاني)', isFree: true },
  { id: 'mistralai/mistral-7b-instruct:free', name: 'Mistral 7B Instruct (مجاني)', isFree: true },
];

const EXAM_KEYWORDS = [
  'official exam',
  'final exam',
  'graded assessment',
  'proctored',
  'captcha',
  'اختبار رسمي',
  'امتحان نهائي',
  'تقييم رسمي',
  'اختبار تقييمي',
];

function utcNow(): string {
  return new Date().toISOString();
}

function getCipherKey(): Buffer {
  const envSecret = process.env.QUREO_LOCAL_SECRET;
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  if (!fs.existsSync(KEY_SECRET_FILE)) {
    fs.writeFileSync(KEY_SECRET_FILE, crypto.randomBytes(32), { mode: 0o600 });
  }
  return crypto.createHash('sha256').update(fs.readFileSync(KEY_SECRET_FILE)).digest();
}

function protectSecret(plaintext: string): string {
  if (!plaintext) return '';
  const key = getCipherKey();
  const raw = Buffer.from(plaintext, 'utf8');
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw[i] ^ key[i % key.length];
  }
  return 'enc:' + out.toString('base64url');
}

function unprotectSecret(stored: string | null | undefined): string {
  if (!stored) return '';
  if (!stored.startsWith('enc:')) return stored;
  const key = getCipherKey();
  const data = Buffer.from(stored.slice(4), 'base64url');
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = data[i] ^ key[i % key.length];
  }
  return out.toString('utf8');
}

function maskApiKey(plaintext: string): string {
  if (!plaintext) return '';
  if (plaintext.length <= 10) return '*'.repeat(plaintext.length);
  return `${plaintext.slice(0, 6)}...${plaintext.slice(-4)}`;
}

function isAllowedQureoUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_QUREO_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

function isModelFree(modelId: string): boolean {
  return modelId.trim().endsWith(':free');
}

function detectExamOrRestricted(text: string, url = ''): boolean {
  const combined = `${text} ${url}`.toLowerCase();
  return EXAM_KEYWORDS.some((kw) => combined.includes(kw));
}

function extractBasicRequirements(questionText: string): string {
  const lines = questionText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return 'لم يتم العثور على نص واضح للتمرين.';
  return lines.slice(0, 4).join(' • ').slice(0, 600);
}

// Initialize SQLite DB (identical schema to backend/database.py)
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode=WAL;');
db.exec('PRAGMA foreign_keys=ON;');

function initDb(): void {
  const now = utcNow();
  const today = now.slice(0, 10);

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      starting_chapter INTEGER NOT NULL DEFAULT 3,
      stopping_chapter INTEGER,
      starting_lesson INTEGER NOT NULL DEFAULT 1,
      current_chapter INTEGER NOT NULL DEFAULT 3,
      current_lesson INTEGER NOT NULL DEFAULT 1,
      browser TEXT NOT NULL DEFAULT 'Google Chrome',
      ai_provider TEXT NOT NULL DEFAULT 'OpenRouter',
      ai_connected INTEGER NOT NULL DEFAULT 0,
      openrouter_api_key TEXT NOT NULL DEFAULT '',
      selected_model TEXT NOT NULL DEFAULT 'meta-llama/llama-3.3-70b-instruct:free',
      free_models_only INTEGER NOT NULL DEFAULT 1,
      daily_request_limit INTEGER NOT NULL DEFAULT 50,
      requests_today INTEGER NOT NULL DEFAULT 0,
      tokens_today INTEGER NOT NULL DEFAULT 0,
      last_usage_date TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      status TEXT NOT NULL DEFAULT 'idle',
      current_step TEXT NOT NULL DEFAULT 'في انتظار بدء الوكيل',
      current_chapter INTEGER NOT NULL DEFAULT 3,
      current_lesson INTEGER NOT NULL DEFAULT 1,
      extension_connected INTEGER NOT NULL DEFAULT 0,
      extension_paused INTEGER NOT NULL DEFAULT 0,
      active_tab_url TEXT NOT NULL DEFAULT '',
      active_tab_title TEXT NOT NULL DEFAULT '',
      active_tab_is_qureo INTEGER NOT NULL DEFAULT 0,
      exam_detected INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chapters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chapter_number INTEGER NOT NULL UNIQUE,
      title TEXT,
      is_custom_title INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lessons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chapter_number INTEGER NOT NULL,
      lesson_number INTEGER NOT NULL,
      title TEXT,
      source_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      last_position INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(chapter_number, lesson_number)
    );

    CREATE TABLE IF NOT EXISTS question_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chapter_number INTEGER NOT NULL,
      lesson_number INTEGER NOT NULL,
      source_url TEXT NOT NULL DEFAULT '',
      question_text TEXT NOT NULL,
      extracted_requirements TEXT NOT NULL DEFAULT '',
      suggested_solution TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'python',
      explanation TEXT NOT NULL DEFAULT '',
      test_passed INTEGER,
      test_output TEXT NOT NULL DEFAULT '',
      ai_provider_status TEXT NOT NULL DEFAULT 'openrouter_not_connected',
      status TEXT NOT NULL DEFAULT 'analyzed',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS completed_activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chapter_number INTEGER NOT NULL,
      lesson_number INTEGER NOT NULL,
      question_id INTEGER,
      summary TEXT NOT NULL DEFAULT '',
      completed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      message TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL DEFAULT 'info',
      created_at TEXT NOT NULL
    );
  `);

  db.prepare(
    `INSERT OR IGNORE INTO settings (
      id, starting_chapter, stopping_chapter, starting_lesson,
      current_chapter, current_lesson, browser, ai_provider,
      ai_connected, openrouter_api_key, selected_model,
      free_models_only, daily_request_limit, requests_today,
      tokens_today, last_usage_date, updated_at
    ) VALUES (1, 3, NULL, 1, 3, 1, 'Google Chrome', 'OpenRouter', 0, '',
              'meta-llama/llama-3.3-70b-instruct:free', 1, 50, 0, 0, ?, ?)`
  ).run(today, now);

  db.prepare(
    `INSERT OR IGNORE INTO agent_state (
      id, status, current_step, current_chapter, current_lesson,
      extension_connected, extension_paused, active_tab_url,
      active_tab_title, active_tab_is_qureo, exam_detected,
      last_error, updated_at
    ) VALUES (1, 'idle', 'في انتظار بدء الوكيل', 3, 1, 0, 0, '', '', 0, 0, '', ?)`
  ).run(now);

  db.prepare(
    `INSERT OR IGNORE INTO chapters (chapter_number, title, is_custom_title, status, created_at)
     VALUES (3, NULL, 0, 'in_progress', ?)`
  ).run(now);

  db.prepare(
    `INSERT OR IGNORE INTO lessons (
      chapter_number, lesson_number, title, source_url, status, last_position, updated_at
    ) VALUES (3, 1, NULL, '', 'in_progress', 1, ?)`
  ).run(now);
}

initDb();

function logActivity(eventType: string, message: string, details = '', level = 'info') {
  const now = utcNow();
  const res = db
    .prepare(
      `INSERT INTO activity_logs (event_type, message, details, level, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(eventType, message, details, level, now);
  return {
    id: Number(res.lastInsertRowid),
    eventType,
    message,
    details,
    level,
    createdAt: now,
  };
}

function getFullState() {
  const s = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, any>;
  const a = db.prepare('SELECT * FROM agent_state WHERE id = 1').get() as Record<string, any>;

  const today = utcNow().slice(0, 10);
  if (s.last_usage_date !== today) {
    db.prepare('UPDATE settings SET requests_today = 0, tokens_today = 0, last_usage_date = ? WHERE id = 1').run(today);
    s.requests_today = 0;
    s.tokens_today = 0;
  }

  const rawKey = unprotectSecret(s.openrouter_api_key);

  const chapters = (db.prepare('SELECT * FROM chapters ORDER BY chapter_number ASC').all() as Record<string, any>[]).map(
    (r) => ({
      id: r.id,
      chapterNumber: r.chapter_number,
      title: r.title,
      isCustomTitle: Boolean(r.is_custom_title),
      status: r.status,
      createdAt: r.created_at,
    })
  );

  const lessons = (
    db.prepare('SELECT * FROM lessons ORDER BY chapter_number ASC, lesson_number ASC').all() as Record<string, any>[]
  ).map((r) => ({
    id: r.id,
    chapterNumber: r.chapter_number,
    lessonNumber: r.lesson_number,
    title: r.title,
    sourceUrl: r.source_url,
    status: r.status,
    lastPosition: Boolean(r.last_position),
    updatedAt: r.updated_at,
  }));

  const questions = (
    db.prepare('SELECT * FROM question_history ORDER BY id DESC LIMIT 100').all() as Record<string, any>[]
  ).map((r) => ({
    id: r.id,
    chapterNumber: r.chapter_number,
    lessonNumber: r.lesson_number,
    sourceUrl: r.source_url,
    questionText: r.question_text,
    extractedRequirements: r.extracted_requirements,
    suggestedSolution: r.suggested_solution,
    language: r.language,
    explanation: r.explanation,
    testPassed: r.test_passed === null || r.test_passed === undefined ? null : Boolean(r.test_passed),
    testOutput: r.test_output,
    aiProviderStatus: r.ai_provider_status,
    status: r.status,
    createdAt: r.created_at,
  }));

  const completedActivities = (
    db.prepare('SELECT * FROM completed_activities ORDER BY id DESC LIMIT 100').all() as Record<string, any>[]
  ).map((r) => ({
    id: r.id,
    chapterNumber: r.chapter_number,
    lessonNumber: r.lesson_number,
    questionId: r.question_id,
    summary: r.summary,
    completedAt: r.completed_at,
  }));

  const activityLogs = (
    db.prepare('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 80').all() as Record<string, any>[]
  ).map((r) => ({
    id: r.id,
    eventType: r.event_type,
    message: r.message,
    details: r.details,
    level: r.level,
    createdAt: r.created_at,
  }));

  return {
    settings: {
      startingChapter: s.starting_chapter,
      stoppingChapter: s.stopping_chapter,
      startingLesson: s.starting_lesson,
      currentChapter: s.current_chapter,
      currentLesson: s.current_lesson,
      browser: s.browser,
      aiProvider: s.ai_provider,
      aiConnected: Boolean(s.ai_connected),
      hasApiKey: Boolean(rawKey),
      apiKeyMasked: maskApiKey(rawKey),
      selectedModel: s.selected_model,
      freeModelsOnly: Boolean(s.free_models_only),
      dailyRequestLimit: s.daily_request_limit,
      requestsToday: s.requests_today,
      tokensToday: s.tokens_today,
    },
    agent: {
      status: a.status,
      currentStep: a.current_step,
      currentChapter: a.current_chapter,
      currentLesson: a.current_lesson,
      extensionConnected: Boolean(a.extension_connected),
      extensionPaused: Boolean(a.extension_paused),
      activeTabUrl: a.active_tab_url,
      activeTabTitle: a.active_tab_title,
      activeTabIsQureo: Boolean(a.active_tab_is_qureo),
      examDetected: Boolean(a.exam_detected),
      lastError: a.last_error,
      updatedAt: a.updated_at,
    },
    chapters,
    lessons,
    questions,
    completedActivities,
    activityLogs,
  };
}

// Restricted sandbox execution
const FORBIDDEN_PYTHON_PATTERNS = [
  /\bimport\s+(os|sys|subprocess|socket|shutil|pathlib|http|urllib|requests|httpx|ctypes|multiprocessing|threading|importlib|pty|fcntl|signal)\b/,
  /\bfrom\s+(os|sys|subprocess|socket|shutil|pathlib|http|urllib|requests|httpx|ctypes|multiprocessing|threading|importlib|pty|fcntl|signal)\b/,
  /\b(eval|exec|compile|__import__|open|breakpoint)\s*\(/,
];

const FORBIDDEN_JS_PATTERNS = [
  /\brequire\s*\(/,
  /\bimport\s+/,
  /\bprocess\b/,
  /\bchild_process\b/,
  /\bfs\b/,
  /\bfetch\s*\(/,
  /\beval\s*\(/,
  /\bFunction\s*\(/,
  /\bglobalThis\b/,
];

async function runRestrictedCode(
  code: string,
  language: 'python' | 'javascript' = 'python',
  stdinData = ''
): Promise<{ passed: boolean; stdout: string; stderr: string; exitCode: number; timedOut: boolean }> {
  if (!code || code.length > 12000) {
    return {
      passed: false,
      stdout: '',
      stderr: 'حجم الكود غير صالح أو يتجاوز الحد المسموح (12000 حرف).',
      exitCode: -1,
      timedOut: false,
    };
  }

  const patterns = language === 'python' ? FORBIDDEN_PYTHON_PATTERNS : FORBIDDEN_JS_PATTERNS;
  for (const pat of patterns) {
    if (pat.test(code)) {
      return {
        passed: false,
        stdout: '',
        stderr: 'تم حظر تعبير أو وحدة غير مسموح بها في بيئة الاختبار المقيدة.',
        exitCode: -1,
        timedOut: false,
      };
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qureo_sandbox_'));
  try {
    const cleanEnv = {
      PATH: process.env.PATH || '',
      PYTHONIOENCODING: 'utf-8',
      PYTHONDONTWRITEBYTECODE: '1',
    };

    let cmd = '';
    let args: string[] = [];

    if (language === 'python') {
      const target = path.join(tmpDir, 'practice.py');
      fs.writeFileSync(target, code, 'utf8');
      cmd = process.platform === 'win32' ? 'python' : 'python3';
      args = ['-I', '-B', target];
    } else {
      const target = path.join(tmpDir, 'practice.mjs');
      fs.writeFileSync(target, code, 'utf8');
      cmd = process.execPath;
      args = ['--disallow-code-generation-from-strings', target];
    }

    return await new Promise((resolve) => {
      const child = execFile(
        cmd,
        args,
        {
          cwd: tmpDir,
          env: cleanEnv,
          timeout: 3000,
          maxBuffer: 128 * 1024,
        },
        (err, stdout, stderr) => {
          if (err && (err as any).killed) {
            resolve({
              passed: false,
              stdout: '',
              stderr: 'انتهت مهلة التنفيذ (3 ثوانٍ كحد أقصى).',
              exitCode: -1,
              timedOut: true,
            });
            return;
          }
          const codeNum = err && typeof (err as any).code === 'number' ? (err as any).code : err ? 1 : 0;
          resolve({
            passed: !err,
            stdout: (stdout || '').slice(0, 4000),
            stderr: (stderr || '').slice(0, 4000),
            exitCode: codeNum,
            timedOut: false,
          });
        }
      );

      if (stdinData && child.stdin) {
        child.stdin.write(stdinData);
        child.stdin.end();
      }
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// Express & WebSocket Setup
const app = express();
app.use(express.json({ limit: '512kb' }));

// CORS restricted to localhost and Chrome extension origins
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (
    origin &&
    (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || /^chrome-extension:\/\/[a-z]{32}$/.test(origin))
  ) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

const server = http.createServer(app);
const dashboardSockets = new Set<WebSocket>();
const extensionSockets = new Set<WebSocket>();

const wssDashboard = new WebSocketServer({ noServer: true });
const wssExtension = new WebSocketServer({ noServer: true });

function broadcastDashboards(payload: unknown): void {
  const raw = JSON.stringify(payload);
  for (const ws of dashboardSockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(raw);
    }
  }
}

function broadcastState(): void {
  broadcastDashboards({ type: 'state', data: getFullState() });
}

function sendToExtensions(payload: unknown): void {
  const raw = JSON.stringify(payload);
  for (const ws of extensionSockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(raw);
    }
  }
}

function emitEvent(eventType: string, message: string, details = '', level = 'info'): void {
  const entry = logActivity(eventType, message, details, level);
  broadcastDashboards({ type: 'activity', data: entry });
}

async function processPractice(params: {
  questionText: string;
  chapterNumber?: number | null;
  lessonNumber?: number | null;
  sourceUrl?: string;
  codeToTest?: string | null;
  language?: 'python' | 'javascript';
}) {
  const now = utcNow();
  const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, any>;
  const chap = params.chapterNumber || settings.current_chapter;
  const less = params.lessonNumber || settings.current_lesson;
  const sourceUrl = params.sourceUrl || '';
  const language: 'python' | 'javascript' = params.language === 'javascript' ? 'javascript' : 'python';

  if (detectExamOrRestricted(params.questionText, sourceUrl)) {
    db.prepare(
      "UPDATE agent_state SET exam_detected = 1, status = 'paused', current_step = 'تم رصد اختبار رسمي — التوقف الإلزامي', updated_at = ? WHERE id = 1"
    ).run(now);
    emitEvent('safety_block', 'تم حظر المعالجة: المحتوى يبدو كاختبار رسمي أو تقييم مُقيّم.', sourceUrl, 'error');
    throw new Error('لا يُسمح بأتمتة الاختبارات الرسمية أو التقييمات المعتمدة.');
  }

  emitEvent('question_detected', `تم رصد تمرين تدريبي · الفصل ${chap} الدرس ${less}`);

  let requirements = extractBasicRequirements(params.questionText);
  let suggestedSolution = (params.codeToTest || '').trim();
  let explanation = '';
  let aiStatus = 'openrouter_not_connected';

  const rawKey = unprotectSecret(settings.openrouter_api_key);
  const selectedModel = String(settings.selected_model || '');
  const freeOnly = Boolean(settings.free_models_only);

  if (rawKey) {
    if (freeOnly && !isModelFree(selectedModel)) {
      aiStatus = 'paid_model_blocked';
      explanation = `تم منع استدعاء الذكاء الاصطناعي لأن وضع النماذج المجانية فقط مفعّل والنموذج المحدد (${selectedModel}) ليس نموذجاً مجانياً (:free).`;
      emitEvent('ai_blocked', explanation, selectedModel, 'warning');
    } else if (settings.requests_today >= settings.daily_request_limit) {
      aiStatus = 'rate_limit_reached';
      explanation = 'تم الوصول إلى الحد اليومي المسموح به لطلبات OpenRouter.';
      emitEvent('ai_limit', explanation, '', 'warning');
    } else {
      emitEvent('ai_analysis', `جاري تحليل التمرين عبر OpenRouter (${selectedModel})`);
      try {
        const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${rawKey}`,
            'Content-Type': 'application/json',
            'X-Title': 'QUREO AI Agent Local Assistant',
          },
          body: JSON.stringify({
            model: selectedModel,
            temperature: 0.2,
            messages: [
              {
                role: 'system',
                content:
                  'أنت مساعد تعليمي متخصص في شرح تدريبات البرمجة لطلاب منصة QUREO باللغة العربية الواضحة. لا تقم بأتمتة الاختبارات الرسمية. أرجع النتيجة بصيغة JSON فقط بالمفاتيح: {"requirements": "...", "solution_code": "...", "explanation": "..."}',
              },
              {
                role: 'user',
                content: `الفصل: ${chap} | الدرس: ${less} | اللغة: ${language}\n\nنص التمرين:\n${params.questionText}`,
              },
            ],
          }),
        });

        if (!resp.ok) {
          const errText = await resp.text();
          throw new Error(`OpenRouter HTTP ${resp.status}: ${errText.slice(0, 200)}`);
        }

        const body = (await resp.json()) as any;
        const content = String(body?.choices?.[0]?.message?.content || '');
        const tokens = Number(body?.usage?.total_tokens || 0);

        let parsed: Record<string, any> | null = null;
        const match = content.match(/\{[\s\S]*\}/);
        if (match) {
          try {
            parsed = JSON.parse(match[0]);
          } catch {
            parsed = null;
          }
        }

        if (parsed) {
          if (parsed.requirements) requirements = String(parsed.requirements);
          if (!suggestedSolution && parsed.solution_code) suggestedSolution = String(parsed.solution_code);
          explanation = String(parsed.explanation || content);
        } else {
          explanation = content;
        }

        aiStatus = 'completed';
        db.prepare(
          'UPDATE settings SET requests_today = requests_today + 1, tokens_today = tokens_today + ?, ai_connected = 1, updated_at = ? WHERE id = 1'
        ).run(tokens, now);
        emitEvent('solution_generated', 'تم توليد الحل والشرح عبر OpenRouter');
      } catch (err: any) {
        aiStatus = 'openrouter_error';
        explanation = `تعذر الاتصال بـ OpenRouter: ${err?.message || err}`;
        emitEvent('ai_error', explanation, '', 'error');
      }
    }
  } else {
    explanation =
      'مزود الذكاء الاصطناعي (OpenRouter) غير متصل حالياً. تم استخراج متطلبات التمرين محلياً، ويمكنك ربط مفتاح OpenRouter في صفحة إعدادات الذكاء الاصطناعي لتوليد الحلول والشروحات.';
  }

  let testPassed: number | null = null;
  let testOutput = '';
  if (suggestedSolution) {
    const sandboxRes = await runRestrictedCode(suggestedSolution, language);
    testPassed = sandboxRes.passed ? 1 : 0;
    testOutput = (sandboxRes.stdout || sandboxRes.stderr || 'اكتمل التنفيذ بدون مخرجات.').trim();
    emitEvent(
      'code_test',
      `نتيجة اختبار الكود المقيد: ${sandboxRes.passed ? 'نجاح' : 'فشل'}`,
      testOutput.slice(0, 200),
      sandboxRes.passed ? 'success' : 'warning'
    );
  }

  const insertRes = db
    .prepare(
      `INSERT INTO question_history (
        chapter_number, lesson_number, source_url, question_text,
        extracted_requirements, suggested_solution, language,
        explanation, test_passed, test_output, ai_provider_status,
        status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      chap,
      less,
      sourceUrl,
      params.questionText,
      requirements,
      suggestedSolution,
      language,
      explanation,
      testPassed,
      testOutput,
      aiStatus,
      testPassed !== null ? 'tested' : 'analyzed',
      now
    );

  const qid = Number(insertRes.lastInsertRowid);

  db.prepare(
    `INSERT OR IGNORE INTO chapters (chapter_number, title, is_custom_title, status, created_at)
     VALUES (?, NULL, 0, 'in_progress', ?)`
  ).run(chap, now);

  db.prepare(
    `INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
     VALUES (?, ?, NULL, ?, 'in_progress', 1, ?)
     ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET
       source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE lessons.source_url END,
       updated_at = excluded.updated_at`
  ).run(chap, less, sourceUrl, now);

  db.prepare(
    "UPDATE agent_state SET current_step = 'تم حفظ نتيجة التمرين في قاعدة البيانات', current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1"
  ).run(chap, less, now);

  emitEvent('progress_saved', `تم حفظ التمرين رقم ${qid} في SQLite`);
  return { questionId: qid, aiStatus, testPassed: testPassed === null ? null : Boolean(testPassed) };
}

// REST Endpoints
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', mode: 'express-node', db: 'sqlite', time: utcNow() });
});

app.get('/api/state', (_req, res) => {
  res.json(getFullState());
});

app.post('/api/agent/control', (req, res) => {
  const action = String(req.body?.action || '');
  if (!['start', 'pause', 'resume', 'stop'].includes(action)) {
    res.status(400).json({ detail: 'إجراء التحكم غير صالح.' });
    return;
  }

  const now = utcNow();
  const agent = db.prepare('SELECT * FROM agent_state WHERE id = 1').get() as Record<string, any>;

  if (action === 'start') {
    if (agent.exam_detected) {
      res.status(400).json({ detail: 'تم إيقاف التشغيل لوجود تحذير اختبار رسمي.' });
      return;
    }
    const extConnected = Boolean(agent.extension_connected);
    const newStatus = extConnected ? 'running' : 'waiting_for_extension';
    const step = extConnected
      ? 'متصل بمتصفح Chrome · في انتظار محتوى الدرس المصرح به'
      : 'في انتظار اتصال إضافة QUREO Agent Connector في Chrome';
    db.prepare(
      "UPDATE agent_state SET status = ?, current_step = ?, last_error = '', updated_at = ? WHERE id = 1"
    ).run(newStatus, step, now);
    emitEvent('agent_start', step, `الفصل ${agent.current_chapter} · الدرس ${agent.current_lesson}`);
  } else if (action === 'pause') {
    db.prepare(
      "UPDATE agent_state SET status = 'paused', current_step = 'تم إيقاف الوكيل مؤقتاً مع حفظ الحالة', updated_at = ? WHERE id = 1"
    ).run(now);
    emitEvent('agent_pause', 'تم إيقاف الوكيل مؤقتاً', '', 'warning');
  } else if (action === 'resume') {
    const extConnected = Boolean(agent.extension_connected);
    const newStatus = extConnected ? 'running' : 'waiting_for_extension';
    const step = extConnected ? 'تم استئناف العمل من آخر موضع محفوظ' : 'بانتظار إعادة اتصال إضافة Chrome للاستئناف';
    db.prepare('UPDATE agent_state SET status = ?, current_step = ?, updated_at = ? WHERE id = 1').run(
      newStatus,
      step,
      now
    );
    emitEvent('agent_resume', step);
  } else if (action === 'stop') {
    // Save state before stopping
    db.prepare('UPDATE settings SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1').run(
      agent.current_chapter,
      agent.current_lesson,
      now
    );
    db.prepare(
      "UPDATE agent_state SET status = 'stopped', current_step = 'تم حفظ الحالة وإيقاف الوكيل بأمان', updated_at = ? WHERE id = 1"
    ).run(now);
    emitEvent(
      'agent_stop',
      'تم حفظ التقدم وإيقاف الوكيل فوراً',
      `آخر موضع محفوظ: الفصل ${agent.current_chapter} · الدرس ${agent.current_lesson}`,
      'warning'
    );
  }

  sendToExtensions({ type: 'agent_control', action });
  broadcastState();
  res.json({ ok: true, state: getFullState() });
});

app.post('/api/position', (req, res) => {
  const startingChapter = Number(req.body?.startingChapter);
  const stoppingChapter =
    req.body?.stoppingChapter === null || req.body?.stoppingChapter === undefined || req.body?.stoppingChapter === ''
      ? null
      : Number(req.body?.stoppingChapter);
  const startingLesson = Number(req.body?.startingLesson);
  const currentChapter = Number(req.body?.currentChapter);
  const currentLesson = Number(req.body?.currentLesson);

  const validInt = (n: number) => Number.isInteger(n) && n >= 1 && n <= 100;
  if (!validInt(startingChapter) || !validInt(startingLesson) || !validInt(currentChapter) || !validInt(currentLesson)) {
    res.status(400).json({ detail: 'أرقام الفصول والدروس يجب أن تكون بين 1 و 100.' });
    return;
  }
  if (stoppingChapter !== null && (!validInt(stoppingChapter) || stoppingChapter < startingChapter)) {
    res.status(400).json({ detail: 'فصل التوقف يجب أن يكون أكبر من أو يساوي فصل البداية.' });
    return;
  }

  const now = utcNow();
  db.prepare(
    `UPDATE settings SET
      starting_chapter = ?, stopping_chapter = ?, starting_lesson = ?,
      current_chapter = ?, current_lesson = ?, updated_at = ?
     WHERE id = 1`
  ).run(startingChapter, stoppingChapter, startingLesson, currentChapter, currentLesson, now);

  db.prepare('UPDATE agent_state SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1').run(
    currentChapter,
    currentLesson,
    now
  );
  db.prepare('UPDATE lessons SET last_position = 0').run();
  db.prepare(
    "INSERT OR IGNORE INTO chapters (chapter_number, title, is_custom_title, status, created_at) VALUES (?, NULL, 0, 'in_progress', ?)"
  ).run(currentChapter, now);
  db.prepare(
    `INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
     VALUES (?, ?, NULL, '', 'in_progress', 1, ?)
     ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET last_position = 1, updated_at = excluded.updated_at`
  ).run(currentChapter, currentLesson, now);

  logActivity('position_updated', `تم تحديث الموضع إلى الفصل ${currentChapter} · الدرس ${currentLesson}`);
  broadcastState();
  res.json(getFullState());
});

app.post('/api/chapters', (req, res) => {
  const chapterNumber = Number(req.body?.chapterNumber);
  const title = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 160) : null;
  if (!Number.isInteger(chapterNumber) || chapterNumber < 1 || chapterNumber > 100) {
    res.status(400).json({ detail: 'رقم الفصل غير صالح.' });
    return;
  }
  const now = utcNow();
  db.prepare(
    `INSERT INTO chapters (chapter_number, title, is_custom_title, status, created_at)
     VALUES (?, ?, ?, 'pending', ?)
     ON CONFLICT(chapter_number) DO UPDATE SET
       title = COALESCE(excluded.title, chapters.title),
       is_custom_title = CASE WHEN excluded.title IS NOT NULL THEN 1 ELSE chapters.is_custom_title END`
  ).run(chapterNumber, title, title ? 1 : 0, now);
  logActivity('chapter_saved', `تم حفظ الفصل رقم ${chapterNumber}`);
  broadcastState();
  res.json(getFullState());
});

app.post('/api/lessons', (req, res) => {
  const chapterNumber = Number(req.body?.chapterNumber);
  const lessonNumber = Number(req.body?.lessonNumber);
  const title = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 160) : null;
  const status = ['pending', 'in_progress', 'completed'].includes(req.body?.status) ? req.body.status : 'pending';
  if (
    !Number.isInteger(chapterNumber) ||
    chapterNumber < 1 ||
    chapterNumber > 100 ||
    !Number.isInteger(lessonNumber) ||
    lessonNumber < 1 ||
    lessonNumber > 100
  ) {
    res.status(400).json({ detail: 'رقم الفصل أو الدرس غير صالح.' });
    return;
  }
  const now = utcNow();
  db.prepare(
    "INSERT OR IGNORE INTO chapters (chapter_number, title, is_custom_title, status, created_at) VALUES (?, NULL, 0, 'pending', ?)"
  ).run(chapterNumber, now);
  db.prepare(
    `INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
     VALUES (?, ?, ?, '', ?, 0, ?)
     ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET
       title = COALESCE(excluded.title, lessons.title),
       status = excluded.status,
       updated_at = excluded.updated_at`
  ).run(chapterNumber, lessonNumber, title, status, now);
  broadcastState();
  res.json(getFullState());
});

app.post('/api/lessons/complete', (req, res) => {
  const chapterNumber = Number(req.body?.chapterNumber);
  const lessonNumber = Number(req.body?.lessonNumber);
  const questionId = req.body?.questionId ? Number(req.body.questionId) : null;
  const summary =
    typeof req.body?.summary === 'string' && req.body.summary.trim()
      ? req.body.summary.trim().slice(0, 400)
      : `إتمام تدريب الفصل ${chapterNumber} الدرس ${lessonNumber}`;
  if (!Number.isInteger(chapterNumber) || !Number.isInteger(lessonNumber)) {
    res.status(400).json({ detail: 'أرقام الفصل والدرس مطلوبة.' });
    return;
  }
  const now = utcNow();
  db.prepare(
    `INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
     VALUES (?, ?, NULL, '', 'completed', 0, ?)
     ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET status = 'completed', updated_at = excluded.updated_at`
  ).run(chapterNumber, lessonNumber, now);
  db.prepare(
    'INSERT INTO completed_activities (chapter_number, lesson_number, question_id, summary, completed_at) VALUES (?, ?, ?, ?, ?)'
  ).run(chapterNumber, lessonNumber, questionId, summary, now);

  const nextLesson = lessonNumber + 1;
  db.prepare('UPDATE settings SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1').run(
    chapterNumber,
    nextLesson,
    now
  );
  db.prepare('UPDATE agent_state SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1').run(
    chapterNumber,
    nextLesson,
    now
  );

  logActivity('lesson_completed', `تم تسجيل إتمام الفصل ${chapterNumber} · الدرس ${lessonNumber}`);
  broadcastState();
  res.json(getFullState());
});

app.post('/api/practice/analyze', async (req, res) => {
  const questionText = typeof req.body?.questionText === 'string' ? req.body.questionText.trim() : '';
  if (questionText.length < 4 || questionText.length > 12000) {
    res.status(400).json({ detail: 'نص التمرين يجب أن يكون بين 4 و 12000 حرف.' });
    return;
  }
  try {
    const result = await processPractice({
      questionText,
      chapterNumber: req.body?.chapterNumber ? Number(req.body.chapterNumber) : null,
      lessonNumber: req.body?.lessonNumber ? Number(req.body.lessonNumber) : null,
      sourceUrl: typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl.slice(0, 500) : '',
      codeToTest: typeof req.body?.codeToTest === 'string' ? req.body.codeToTest.slice(0, 12000) : null,
      language: req.body?.language === 'javascript' ? 'javascript' : 'python',
    });
    broadcastState();
    res.json({ ok: true, result, state: getFullState() });
  } catch (err: any) {
    broadcastState();
    res.status(400).json({ detail: err?.message || 'تعذر تحليل التمرين.' });
  }
});

app.post('/api/sandbox/test', async (req, res) => {
  const code = typeof req.body?.code === 'string' ? req.body.code : '';
  const language: 'python' | 'javascript' = req.body?.language === 'javascript' ? 'javascript' : 'python';
  const stdin = typeof req.body?.stdin === 'string' ? req.body.stdin.slice(0, 2000) : '';
  if (!code.trim()) {
    res.status(400).json({ detail: 'الكود مطلوب للاختبار.' });
    return;
  }
  const result = await runRestrictedCode(code, language, stdin);
  logActivity(
    'sandbox_test',
    `اختبار كود (${language}): ${result.passed ? 'نجاح' : 'فشل'}`,
    (result.stdout || result.stderr).slice(0, 180),
    result.passed ? 'success' : 'warning'
  );
  broadcastState();
  res.json(result);
});

app.post('/api/ai/settings', (req, res) => {
  const now = utcNow();
  const current = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, any>;
  const freeOnly =
    typeof req.body?.freeModelsOnly === 'boolean' ? req.body.freeModelsOnly : Boolean(current.free_models_only);
  const model =
    typeof req.body?.selectedModel === 'string' && req.body.selectedModel.trim()
      ? req.body.selectedModel.trim().slice(0, 160)
      : String(current.selected_model);

  if (freeOnly && !isModelFree(model)) {
    res.status(400).json({
      detail: 'وضع النماذج المجانية فقط مفعّل. يجب اختيار نموذج مجاني ينتهي بـ :free.',
    });
    return;
  }

  let storedKey = String(current.openrouter_api_key || '');
  let aiConnected = Number(current.ai_connected || 0);

  if (req.body?.clearApiKey) {
    storedKey = '';
    aiConnected = 0;
  } else if (typeof req.body?.apiKey === 'string' && req.body.apiKey.trim()) {
    storedKey = protectSecret(req.body.apiKey.trim().slice(0, 300));
    aiConnected = 0;
  }

  const limitRaw = req.body?.dailyRequestLimit ? Number(req.body.dailyRequestLimit) : Number(current.daily_request_limit);
  const dailyRequestLimit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 500 ? limitRaw : 50;

  db.prepare(
    `UPDATE settings SET
      openrouter_api_key = ?, selected_model = ?, free_models_only = ?,
      daily_request_limit = ?, ai_connected = ?, updated_at = ?
     WHERE id = 1`
  ).run(storedKey, model, freeOnly ? 1 : 0, dailyRequestLimit, aiConnected, now);

  logActivity('ai_settings', 'تم تحديث إعدادات OpenRouter بأمان على الخادم');
  broadcastState();
  res.json(getFullState());
});

app.post('/api/ai/test', async (_req, res) => {
  const now = utcNow();
  const s = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, any>;
  const rawKey = unprotectSecret(s.openrouter_api_key);

  let testResult: { connected: boolean; message: string; label?: string } = {
    connected: false,
    message: 'لم يتم إعداد مفتاح OpenRouter API بعد.',
  };

  if (rawKey) {
    try {
      const resp = await fetch('https://openrouter.ai/api/v1/auth/key', {
        headers: { Authorization: `Bearer ${rawKey}` },
      });
      if (resp.ok) {
        const body = (await resp.json()) as any;
        testResult = {
          connected: true,
          message: 'تم التحقق من اتصال OpenRouter بنجاح.',
          label: body?.data?.label || '',
        };
      } else {
        testResult = {
          connected: false,
          message: `فشل التحقق من المفتاح (رمز الحالة ${resp.status}).`,
        };
      }
    } catch (err: any) {
      testResult = {
        connected: false,
        message: `تعذر الوصول إلى خادم OpenRouter: ${err?.message || err}`,
      };
    }
  }

  db.prepare('UPDATE settings SET ai_connected = ?, updated_at = ? WHERE id = 1').run(
    testResult.connected ? 1 : 0,
    now
  );
  logActivity(
    'ai_test',
    testResult.message,
    testResult.label || '',
    testResult.connected ? 'success' : 'warning'
  );
  broadcastState();
  res.json({ test: testResult, state: getFullState() });
});

app.get('/api/ai/models', async (req, res) => {
  const freeOnly = req.query.freeOnly !== 'false';
  try {
    const resp = await fetch('https://openrouter.ai/api/v1/models');
    if (resp.ok) {
      const body = (await resp.json()) as any;
      const list = (body?.data || [])
        .map((m: any) => {
          const id = String(m.id || '');
          const pricing = m.pricing || {};
          const freeFlag =
            isModelFree(id) ||
            ((pricing.prompt === '0' || pricing.prompt === '0.0') &&
              (pricing.completion === '0' || pricing.completion === '0.0'));
          return { id, name: String(m.name || id), isFree: freeFlag };
        })
        .filter((m: any) => !freeOnly || m.isFree)
        .slice(0, 40);
      if (list.length > 0) {
        res.json({ models: list });
        return;
      }
    }
  } catch {
    // Fallback to verified free models list
  }
  res.json({ models: VERIFIED_FREE_MODELS });
});

async function handleExtensionMessage(msg: any) {
  const type = String(msg?.type || '');
  const allowedTypes = ['hello', 'tab_update', 'extracted_content', 'pause', 'resume', 'disconnect', 'heartbeat'];
  if (!allowedTypes.includes(type)) {
    throw new Error('نوع رسالة الإضافة غير صالح.');
  }
  const now = utcNow();
  const tabUrl = typeof msg?.tabUrl === 'string' ? msg.tabUrl.slice(0, 500) : '';
  const tabTitle = typeof msg?.tabTitle === 'string' ? msg.tabTitle.slice(0, 300) : '';
  const isQureo = isAllowedQureoUrl(tabUrl);
  const isExamWarning = Boolean(msg?.isExamWarning);

  if (type === 'hello' || type === 'heartbeat' || type === 'tab_update') {
    db.prepare(
      `UPDATE agent_state SET
        extension_connected = 1, active_tab_url = ?, active_tab_title = ?,
        active_tab_is_qureo = ?, exam_detected = ?, updated_at = ?
       WHERE id = 1`
    ).run(tabUrl, tabTitle, isQureo ? 1 : 0, isExamWarning ? 1 : 0, now);

    if (type === 'hello') {
      logActivity('chrome_connected', 'تم الاتصال بإضافة QUREO Agent Connector في Chrome');
    }
    if (isExamWarning) {
      logActivity('safety_warning', 'رصد صفحة اختبار محتملة في المتصفح — الوضع مقيد', tabUrl, 'warning');
    }
    broadcastState();
    return { ok: true, isQureo };
  }

  if (type === 'pause') {
    db.prepare(
      "UPDATE agent_state SET extension_paused = 1, status = 'paused', current_step = 'تم الإيقاف المؤقت من إضافة Chrome', updated_at = ? WHERE id = 1"
    ).run(now);
    logActivity('extension_pause', 'تم إيقاف الجسر مؤقتاً من إضافة المتصفح', '', 'warning');
    broadcastState();
    return { ok: true };
  }

  if (type === 'resume') {
    db.prepare('UPDATE agent_state SET extension_paused = 0, updated_at = ? WHERE id = 1').run(now);
    logActivity('extension_resume', 'تم استئناف الجسر من إضافة المتصفح');
    broadcastState();
    return { ok: true };
  }

  if (type === 'disconnect') {
    db.prepare('UPDATE agent_state SET extension_connected = 0, active_tab_is_qureo = 0, updated_at = ? WHERE id = 1').run(
      now
    );
    logActivity('chrome_disconnected', 'تم قطع اتصال إضافة Chrome', '', 'warning');
    broadcastState();
    return { ok: true };
  }

  if (type === 'extracted_content') {
    if (!isQureo) {
      throw new Error('يُسمح فقط باستقبال محتوى التدريبات من نطاقات QUREO المصرح بها.');
    }
    if (!msg?.userConfirmed) {
      throw new Error('يلزم تأكيد المستخدم قبل إرسال محتوى الصفحة.');
    }
    const text = String(msg?.questionText || msg?.lessonText || '').trim();
    if (!text) {
      throw new Error('المحتوى المستخرج فارغ.');
    }
    const result = await processPractice({
      questionText: text.slice(0, 12000),
      chapterNumber: msg?.chapterNumber ? Number(msg.chapterNumber) : null,
      lessonNumber: msg?.lessonNumber ? Number(msg.lessonNumber) : null,
      sourceUrl: tabUrl,
    });
    broadcastState();
    return { ok: true, result };
  }

  return { ok: true };
}

app.post('/api/extension/message', async (req, res) => {
  try {
    const reply = await handleExtensionMessage(req.body);
    res.json(reply);
  } catch (err: any) {
    res.status(400).json({ detail: err?.message || 'رسالة غير صالحة.' });
  }
});

// WebSocket Upgrade Handling
server.on('upgrade', (request, socket, head) => {
  const pathname = new URL(request.url || '/', `http://localhost:${PORT}`).pathname;
  if (pathname === '/ws/dashboard') {
    wssDashboard.handleUpgrade(request, socket, head, (ws) => {
      wssDashboard.emit('connection', ws, request);
    });
  } else if (pathname === '/ws/extension') {
    wssExtension.handleUpgrade(request, socket, head, (ws) => {
      wssExtension.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

wssDashboard.on('connection', (ws) => {
  dashboardSockets.add(ws);
  ws.send(JSON.stringify({ type: 'state', data: getFullState() }));
  ws.on('close', () => {
    dashboardSockets.delete(ws);
  });
});

wssExtension.on('connection', (ws) => {
  extensionSockets.add(ws);
  ws.on('message', async (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      const reply = await handleExtensionMessage(msg);
      ws.send(JSON.stringify(reply));
    } catch (err: any) {
      ws.send(JSON.stringify({ ok: false, error: err?.message || 'رسالة غير صالحة' }));
    }
  });
  ws.on('close', () => {
    extensionSockets.delete(ws);
    db.prepare('UPDATE agent_state SET extension_connected = 0, updated_at = ? WHERE id = 1').run(utcNow());
    broadcastState();
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws/')) {
        res.status(404).json({ detail: 'Not found' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`QUREO AI Agent server running on http://localhost:${PORT}`);
  });
}

startServer();
