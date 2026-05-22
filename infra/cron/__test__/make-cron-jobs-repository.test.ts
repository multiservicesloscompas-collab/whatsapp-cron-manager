import { assertEquals } from "@std/assert";
import { makeSqliteDb } from "../../sqlite/make-sqlite-db.ts";
import { makeCronJobsRepository } from "../make-cron-jobs-repository.ts";

const createRepository = async () => {
  const dbResult = await makeSqliteDb({ databasePath: ":memory:" });
  if (dbResult.isFailure) throw new Error(dbResult.getError());

  const sqlite = dbResult.getValue();
  return {
    sqlite,
    repository: makeCronJobsRepository({ database: sqlite.database }),
  };
};

Deno.test("makeCronJobsRepository creates and lists uuid cron jobs", async () => {
  const { sqlite, repository } = await createRepository();

  try {
    const createResult = repository.create({
      name: "Matutino",
      scheduleTime: "08:30",
      days: "*",
      enabled: true,
      targetJid: "saved@g.us",
      messages: [{
        contentType: "static_template",
        staticTemplate: "Hola {{date}}",
        llmPrompt: null,
        llmModel: null,
        fallbackMessages: null,
      }],
      contentType: "static_template",
      staticTemplate: "Hola {{date}}",
      llmPrompt: null,
      llmModel: null,
      fallbackMessages: null,
    });

    assertEquals(createResult.isFailure, false);
    assertEquals(createResult.getValue().id.length, 36);

    const listResult = repository.list();
    assertEquals(listResult.isFailure, false);
    assertEquals(listResult.getValue().length, 1);
    assertEquals(listResult.getValue()[0].name, "Matutino");
    assertEquals(listResult.getValue()[0].executionMode, "sequence");
    assertEquals(listResult.getValue()[0].messages, [{
      contentType: "static_template",
      staticTemplate: "Hola {{date}}",
      llmPrompt: null,
      llmModel: null,
      fallbackMessages: null,
    }]);
  } finally {
    sqlite.close();
  }
});

Deno.test("makeCronJobsRepository validates llm crons", async () => {
  const { sqlite, repository } = await createRepository();

  try {
    const createResult = repository.create({
      name: "Gemini",
      scheduleTime: "19:30",
      days: "1-6",
      enabled: true,
      targetJid: "saved@g.us",
      messages: [{
        contentType: "llm_generated",
        staticTemplate: null,
        llmPrompt: "Escribe un resumen del día",
        llmModel: "gemini-2.5-flash",
        fallbackMessages: ["Mensaje alternativo", "  Otro mensaje  ", ""],
      }],
      contentType: "llm_generated",
      staticTemplate: null,
      llmPrompt: "Escribe un resumen del día",
      llmModel: "gemini-2.5-flash",
      fallbackMessages: ["Mensaje alternativo", "  Otro mensaje  ", ""],
    });

    assertEquals(createResult.isFailure, false);
    assertEquals(createResult.getValue().contentType, "llm_generated");
    assertEquals(createResult.getValue().llmPrompt, "Escribe un resumen del día");
    assertEquals(createResult.getValue().fallbackMessages, [
      "Mensaje alternativo",
      "Otro mensaje",
    ]);
    assertEquals(createResult.getValue().messages, [{
      contentType: "llm_generated",
      staticTemplate: null,
      llmPrompt: "Escribe un resumen del día",
      llmModel: "gemini-2.5-flash",
      fallbackMessages: ["Mensaje alternativo", "Otro mensaje"],
    }]);

    const listResult = repository.list();
    assertEquals(listResult.isFailure, false);
    assertEquals(listResult.getValue()[0].fallbackMessages, [
      "Mensaje alternativo",
      "Otro mensaje",
    ]);
  } finally {
    sqlite.close();
  }
});

Deno.test("makeCronJobsRepository ignores fallback messages for static crons", async () => {
  const { sqlite, repository } = await createRepository();

  try {
    const createResult = repository.create({
      name: "Checklist",
      scheduleTime: "08:30",
      days: "*",
      enabled: true,
      targetJid: "saved@g.us",
      messages: [{
        contentType: "static_template",
        staticTemplate: "Hola {{date}}",
        llmPrompt: null,
        llmModel: null,
        fallbackMessages: ["No debería guardarse", "  Tampoco este  "],
      }],
      contentType: "static_template",
      staticTemplate: "Hola {{date}}",
      llmPrompt: null,
      llmModel: null,
      fallbackMessages: ["No debería guardarse", "  Tampoco este  "],
    });

    assertEquals(createResult.isFailure, false);
    assertEquals(createResult.getValue().contentType, "static_template");
    assertEquals(createResult.getValue().fallbackMessages, null);

    const listResult = repository.list();
    assertEquals(listResult.isFailure, false);
    assertEquals(listResult.getValue()[0].fallbackMessages, null);
  } finally {
    sqlite.close();
  }
});

Deno.test("makeCronJobsRepository normalizes legacy singular payloads into one message", async () => {
  const { sqlite, repository } = await createRepository();

  try {
    const createResult = repository.create({
      name: "Legacy",
      scheduleTime: "08:30",
      days: "*",
      enabled: true,
      targetJid: "saved@g.us",
      contentType: "static_template",
      staticTemplate: "Mensaje legado",
      llmPrompt: null,
      llmModel: null,
      fallbackMessages: null,
    });

    assertEquals(createResult.isFailure, false);
    assertEquals(createResult.getValue().messages, [{
      contentType: "static_template",
      staticTemplate: "Mensaje legado",
      llmPrompt: null,
      llmModel: null,
      fallbackMessages: null,
    }]);
    assertEquals(createResult.getValue().contentType, "static_template");
    assertEquals(createResult.getValue().staticTemplate, "Mensaje legado");
    assertEquals(createResult.getValue().executionMode, "sequence");
  } finally {
    sqlite.close();
  }
});

Deno.test("makeCronJobsRepository persists ordered message sequences with first-item mirrors", async () => {
  const { sqlite, repository } = await createRepository();

  try {
    const createResult = repository.create({
      name: "Secuencia",
      scheduleTime: "19:30",
      days: "1-6",
      enabled: true,
      targetJid: "saved@g.us",
      messages: [
        {
          contentType: "static_template",
          staticTemplate: "Primer mensaje",
          llmPrompt: null,
          llmModel: null,
          fallbackMessages: null,
        },
        {
          contentType: "llm_generated",
          staticTemplate: null,
          llmPrompt: "Resume el cierre",
          llmModel: "gemini-2.5-flash",
          fallbackMessages: ["Fallback 1", "  Fallback 2  "],
        },
      ],
    });

    assertEquals(createResult.isFailure, false);
    assertEquals(createResult.getValue().messages, [
      {
        contentType: "static_template",
        staticTemplate: "Primer mensaje",
        llmPrompt: null,
        llmModel: null,
        fallbackMessages: null,
      },
      {
        contentType: "llm_generated",
        staticTemplate: null,
        llmPrompt: "Resume el cierre",
        llmModel: "gemini-2.5-flash",
        fallbackMessages: ["Fallback 1", "Fallback 2"],
      },
    ]);
    assertEquals(createResult.getValue().contentType, "static_template");
    assertEquals(createResult.getValue().staticTemplate, "Primer mensaje");
    assertEquals(createResult.getValue().fallbackMessages, null);
    assertEquals(createResult.getValue().executionMode, "sequence");

    const row = sqlite.database.prepare(`
      SELECT content_type, static_template, fallback_messages, message_sequence
      FROM cron_jobs
      WHERE id = ?
    `).get(createResult.getValue().id) as {
      content_type: string;
      static_template: string | null;
      fallback_messages: string | null;
      message_sequence: string | null;
    };

    assertEquals(row.content_type, "static_template");
    assertEquals(row.static_template, "Primer mensaje");
    assertEquals(row.fallback_messages, null);
    assertEquals(typeof row.message_sequence, "string");

    const persistedResult = repository.findById(createResult.getValue().id);
    assertEquals(persistedResult.isFailure, false);
    assertEquals(persistedResult.getValue()?.messages.length, 2);
    assertEquals(persistedResult.getValue()?.messages[1].fallbackMessages, [
      "Fallback 1",
      "Fallback 2",
    ]);
  } finally {
    sqlite.close();
  }
});

Deno.test("makeCronJobsRepository validates message sequence size", async () => {
  const { sqlite, repository } = await createRepository();

  try {
    const createResult = repository.create({
      name: "Exceso",
      scheduleTime: "08:30",
      days: "*",
      enabled: true,
      targetJid: "saved@g.us",
      messages: Array.from({ length: 5 }, (_, index) => ({
        contentType: "static_template" as const,
        staticTemplate: `Mensaje ${index + 1}`,
        llmPrompt: null,
        llmModel: null,
        fallbackMessages: null,
      })),
    });

    assertEquals(createResult.isFailure, true);
    assertEquals(createResult.getError(), "El cron debe tener entre 1 y 4 mensajes");
  } finally {
    sqlite.close();
  }
});

Deno.test("makeCronJobsRepository persists random_single execution mode and migrates old rows to sequence", async () => {
  const { sqlite, repository } = await createRepository();

  try {
    const createResult = repository.create({
      name: "Aleatorio",
      scheduleTime: "08:30",
      days: "*",
      enabled: true,
      targetJid: "saved@g.us",
      executionMode: "random_single",
      messages: [{
        contentType: "static_template",
        staticTemplate: "Uno",
        llmPrompt: null,
        llmModel: null,
        fallbackMessages: null,
      }, {
        contentType: "static_template",
        staticTemplate: "Dos",
        llmPrompt: null,
        llmModel: null,
        fallbackMessages: null,
      }],
    });

    assertEquals(createResult.isFailure, false);
    assertEquals(createResult.getValue().executionMode, "random_single");

    const row = sqlite.database.prepare(`
      SELECT execution_mode
      FROM cron_jobs
      WHERE id = ?
    `).get(createResult.getValue().id) as { execution_mode: string };

    assertEquals(row.execution_mode, "random_single");
  } finally {
    sqlite.close();
  }
});

Deno.test("makeCronJobsRepository migrates existing cron_jobs table with fallback_messages", async () => {
  const databasePath = await Deno.makeTempFile({ suffix: ".sqlite" });

  try {
    const initialDbResult = await makeSqliteDb({ databasePath });
    if (initialDbResult.isFailure) throw new Error(initialDbResult.getError());

    const sqlite = initialDbResult.getValue();
    sqlite.database.exec("DROP TABLE cron_jobs");
    sqlite.database.exec(`
      CREATE TABLE cron_jobs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        schedule_time TEXT NOT NULL,
        days TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
        target_jid TEXT NOT NULL,
        content_type TEXT NOT NULL CHECK(content_type IN ('static_template', 'llm_generated')),
        static_template TEXT,
        llm_prompt TEXT,
        llm_model TEXT,
        fallback_messages TEXT,
        message_sequence TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_triggered_at TEXT
      ) STRICT;
    `);
    sqlite.database.prepare(`
      INSERT INTO cron_jobs (
        id,
        name,
        schedule_time,
        days,
        enabled,
        target_jid,
        content_type,
        static_template,
        llm_prompt,
        llm_model,
        fallback_messages,
        message_sequence,
        created_at,
        updated_at,
        last_triggered_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "6685694e-2f51-4540-a66d-1404659b0b29",
      "Matutino legado",
      "08:30",
      "*",
      1,
      "saved@g.us",
      "static_template",
      "Hola legado",
      null,
      null,
      null,
      null,
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
      null,
    );
    sqlite.close();

    const reopenedResult = await makeSqliteDb({ databasePath });
    if (reopenedResult.isFailure) throw new Error(reopenedResult.getError());

    const reopened = reopenedResult.getValue();
    try {
      const columns = reopened.database.prepare("PRAGMA table_info(cron_jobs)")
        .all() as Array<{ name: string }>;
      assertEquals(
        columns.some((column) => column.name === "fallback_messages"),
        true,
      );
      assertEquals(
        columns.some((column) => column.name === "message_sequence"),
        true,
      );
      assertEquals(
        columns.some((column) => column.name === "execution_mode"),
        true,
      );

      const repository = makeCronJobsRepository({ database: reopened.database });
      const listResult = repository.list();
      assertEquals(listResult.isFailure, false);
      assertEquals(listResult.getValue(), [{
        id: "6685694e-2f51-4540-a66d-1404659b0b29",
        name: "Matutino legado",
        scheduleTime: "08:30",
        days: "*",
        enabled: true,
        targetJid: "saved@g.us",
        executionMode: "sequence",
        messages: [{
          contentType: "static_template",
          staticTemplate: "Hola legado",
          llmPrompt: null,
          llmModel: null,
          fallbackMessages: null,
        }],
        contentType: "static_template",
        staticTemplate: "Hola legado",
        llmPrompt: null,
        llmModel: null,
        fallbackMessages: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        lastTriggeredAt: null,
      }]);
    } finally {
      reopened.close();
    }
  } finally {
    await Deno.remove(databasePath).catch(() => undefined);
  }
});
