import type { DatabaseSync } from "node:sqlite";
import { failure, success, type Result } from "../../types/result.ts";
import {
  normalizeCronJobInput,
  validateCronJobId,
  type CronContentType,
  type CronExecutionMode,
  type CronJob,
  type CronJobInput,
  type CronJobMessage,
} from "./cron-job.ts";

export interface CronJobsRepositoryDeps {
  database: DatabaseSync;
}

interface CronJobRow {
  id: string;
  name: string;
  schedule_time: string;
  days: string;
  enabled: number;
  target_jid: string;
  execution_mode: CronExecutionMode;
  content_type: CronContentType;
  static_template: string | null;
  llm_prompt: string | null;
  llm_model: string | null;
  fallback_messages: string | null;
  message_sequence: string | null;
  created_at: string;
  updated_at: string;
  last_triggered_at: string | null;
}

const parseFallbackMessages = (value: string | null): string[] | null => {
  if (!value) return null;

  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;

    const normalized = parsed
      .filter((entry) => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter(Boolean);

    return normalized.length ? normalized : null;
  } catch {
    return null;
  }
};

const serializeFallbackMessages = (value: string[] | null): string | null => {
  if (!value?.length) return null;
  return JSON.stringify(value);
};

const normalizeOptionalText = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

const normalizeMessageFallbackMessages = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null;

  const normalized = value
    .filter((entry) => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean);

  return normalized.length ? normalized : null;
};

const parseMessageSequence = (
  value: string | null,
  fallbackRow: Pick<
    CronJobRow,
    | "content_type"
    | "static_template"
    | "llm_prompt"
    | "llm_model"
    | "fallback_messages"
  >,
): CronJobMessage[] => {
  const fallbackMessage: CronJobMessage = {
    contentType: fallbackRow.content_type,
    staticTemplate: fallbackRow.static_template,
    llmPrompt: fallbackRow.llm_prompt,
    llmModel: fallbackRow.llm_model,
    fallbackMessages: parseFallbackMessages(fallbackRow.fallback_messages),
  };

  if (!value) return [fallbackMessage];

  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length === 0) return [fallbackMessage];

    const normalized = parsed.flatMap((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];

      const raw = entry as Record<string, unknown>;
      const contentType = raw.contentType === "llm_generated"
        ? "llm_generated"
        : raw.contentType === "static_template"
        ? "static_template"
        : null;

      if (!contentType) return [];

      const staticTemplate = normalizeOptionalText(raw.staticTemplate);
      const llmPrompt = normalizeOptionalText(raw.llmPrompt);
      const llmModel = normalizeOptionalText(raw.llmModel);
      const fallbackMessages = normalizeMessageFallbackMessages(
        raw.fallbackMessages,
      );

      if (contentType === "static_template" && !staticTemplate) return [];
      if (contentType === "llm_generated" && !llmPrompt) return [];

      return [{
        contentType,
        staticTemplate,
        llmPrompt,
        llmModel: contentType === "llm_generated" ? llmModel : null,
        fallbackMessages: contentType === "llm_generated" ? fallbackMessages : null,
      } satisfies CronJobMessage];
    });

    return normalized.length ? normalized : [fallbackMessage];
  } catch {
    return [fallbackMessage];
  }
};

const serializeMessageSequence = (messages: CronJobMessage[]): string => {
  return JSON.stringify(messages);
};

const toCronJob = (row: CronJobRow): CronJob => {
  const messages = parseMessageSequence(row.message_sequence, row);
  const firstMessage = messages[0];

  return {
    id: row.id,
    name: row.name,
    scheduleTime: row.schedule_time,
    days: row.days,
    enabled: Boolean(row.enabled),
    targetJid: row.target_jid,
    executionMode: row.execution_mode === "random_single"
      ? "random_single"
      : "sequence",
    messages,
    contentType: firstMessage.contentType,
    staticTemplate: firstMessage.staticTemplate,
    llmPrompt: firstMessage.llmPrompt,
    llmModel: firstMessage.llmModel,
    fallbackMessages: firstMessage.fallbackMessages,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastTriggeredAt: row.last_triggered_at,
  };
};

export const makeCronJobsRepository = (
  deps: CronJobsRepositoryDeps,
) => {
  const listQuery = deps.database.prepare(`
    SELECT *
    FROM cron_jobs
    ORDER BY lower(name), created_at
  `);

  const countQuery = deps.database.prepare(`
    SELECT COUNT(*) AS total
    FROM cron_jobs
  `);

  const findByIdQuery = deps.database.prepare(`
    SELECT *
    FROM cron_jobs
    WHERE id = ?
  `);

  const createQuery = deps.database.prepare(`
    INSERT INTO cron_jobs (
      id, name, schedule_time, days, enabled, target_jid, execution_mode, content_type,
      static_template, llm_prompt, llm_model, fallback_messages, message_sequence, created_at, updated_at, last_triggered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateQuery = deps.database.prepare(`
    UPDATE cron_jobs
    SET name = ?, schedule_time = ?, days = ?, enabled = ?, target_jid = ?,
        execution_mode = ?, content_type = ?, static_template = ?, llm_prompt = ?, llm_model = ?, fallback_messages = ?, message_sequence = ?, updated_at = ?
    WHERE id = ?
  `);

  const deleteQuery = deps.database.prepare(`
    DELETE FROM cron_jobs
    WHERE id = ?
  `);

  const markTriggeredQuery = deps.database.prepare(`
    UPDATE cron_jobs
    SET last_triggered_at = ?, updated_at = ?
    WHERE id = ?
  `);

  const count = (): Result<number, string> => {
    try {
      const row = countQuery.get() as { total: number } | undefined;
      return success(row?.total ?? 0);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al contar cron jobs: ${reason}`);
    }
  };

  const list = (): Result<CronJob[], string> => {
    try {
      const rows = listQuery.all() as unknown as CronJobRow[];
      return success(rows.map(toCronJob));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al listar cron jobs: ${reason}`);
    }
  };

  const findById = (id: string): Result<CronJob | null, string> => {
    const idResult = validateCronJobId(id);
    if (idResult.isFailure) return failure(idResult.getError());

    try {
      const row = findByIdQuery.get(id) as CronJobRow | undefined;
      return success(row ? toCronJob(row) : null);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al buscar cron job: ${reason}`);
    }
  };

  const create = (
    input: CronJobInput,
    id = crypto.randomUUID(),
  ): Result<CronJob, string> => {
    const idResult = validateCronJobId(id);
    if (idResult.isFailure) return failure(idResult.getError());

    const normalizedResult = normalizeCronJobInput(input);
    if (normalizedResult.isFailure) return failure(normalizedResult.getError());

    try {
      const normalized = normalizedResult.getValue();
      const now = new Date().toISOString();

      createQuery.run(
        id,
        normalized.name,
        normalized.scheduleTime,
        normalized.days,
        normalized.enabled ? 1 : 0,
        normalized.targetJid,
        normalized.executionMode,
        normalized.contentType,
        normalized.staticTemplate,
        normalized.llmPrompt,
        normalized.llmModel,
        serializeFallbackMessages(normalized.fallbackMessages),
        serializeMessageSequence(normalized.messages),
        now,
        now,
        null,
      );

      const createdResult = findById(id);
      if (createdResult.isFailure) return failure(createdResult.getError());
      if (!createdResult.getValue()) return failure("Cron job no encontrado");
      return success(createdResult.getValue()!);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al crear cron job: ${reason}`);
    }
  };

  const update = (id: string, input: CronJobInput): Result<CronJob, string> => {
    const idResult = validateCronJobId(id);
    if (idResult.isFailure) return failure(idResult.getError());

    const normalizedResult = normalizeCronJobInput(input);
    if (normalizedResult.isFailure) return failure(normalizedResult.getError());

    try {
      const normalized = normalizedResult.getValue();
      const result = updateQuery.run(
        normalized.name,
        normalized.scheduleTime,
        normalized.days,
        normalized.enabled ? 1 : 0,
        normalized.targetJid,
        normalized.executionMode,
        normalized.contentType,
        normalized.staticTemplate,
        normalized.llmPrompt,
        normalized.llmModel,
        serializeFallbackMessages(normalized.fallbackMessages),
        serializeMessageSequence(normalized.messages),
        new Date().toISOString(),
        id,
      );

      if (result.changes === 0) return failure("Cron job no encontrado");

      const updatedResult = findById(id);
      if (updatedResult.isFailure) return failure(updatedResult.getError());
      if (!updatedResult.getValue()) return failure("Cron job no encontrado");
      return success(updatedResult.getValue()!);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al actualizar cron job: ${reason}`);
    }
  };

  const remove = (id: string): Result<void, string> => {
    const idResult = validateCronJobId(id);
    if (idResult.isFailure) return failure(idResult.getError());

    try {
      const result = deleteQuery.run(id);
      if (result.changes === 0) return failure("Cron job no encontrado");
      return success(undefined);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al eliminar cron job: ${reason}`);
    }
  };

  const markTriggered = (id: string): Result<void, string> => {
    const idResult = validateCronJobId(id);
    if (idResult.isFailure) return failure(idResult.getError());

    try {
      const now = new Date().toISOString();
      const result = markTriggeredQuery.run(now, now, id);
      if (result.changes === 0) return failure("Cron job no encontrado");
      return success(undefined);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al actualizar última ejecución: ${reason}`);
    }
  };

  return {
    count,
    list,
    findById,
    create,
    update,
    delete: remove,
    markTriggered,
  };
};

export type CronJobsRepository = ReturnType<typeof makeCronJobsRepository>;
