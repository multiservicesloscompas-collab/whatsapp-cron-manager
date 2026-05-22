import type { DatabaseSync } from "node:sqlite";
import { failure, success, type Result } from "../../types/result.ts";

export type ContactKind = "manual" | "system";

export interface InternalContact {
  jid: string;
  name: string;
  kind: ContactKind;
  source: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateContactInput {
  jid: string;
  name: string;
  kind?: ContactKind;
  source?: string | null;
}

export interface UpdateContactInput {
  name: string;
  kind?: ContactKind;
  source?: string | null;
}

export interface ContactsRepositoryDeps {
  database: DatabaseSync;
}

export interface DeleteSystemContactsBySourceExceptJidInput {
  source: string;
  keepJid: string;
}

export interface DeleteSystemContactsBySourceExceptJidsInput {
  source: string;
  keepJids: string[];
}

interface ContactRow {
  jid: string;
  name: string;
  kind: ContactKind;
  source: string | null;
  created_at: string;
  updated_at: string;
}

const toContact = (row: ContactRow): InternalContact => ({
  jid: row.jid,
  name: row.name,
  kind: row.kind,
  source: row.source,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const validateInput = (
  jid: string,
  name: string,
): Result<void, string> => {
  if (!jid.trim()) return failure("El JID es obligatorio");
  if (!name.trim()) return failure("El nombre es obligatorio");
  return success(undefined);
};

export const makeContactsRepository = (deps: ContactsRepositoryDeps) => {
  const listQuery = deps.database.prepare(`
    SELECT jid, name, kind, source, created_at, updated_at
    FROM internal_contacts
    ORDER BY
      CASE kind WHEN 'system' THEN 0 ELSE 1 END,
      lower(name),
      lower(jid)
  `);

  const findByJidQuery = deps.database.prepare(`
    SELECT jid, name, kind, source, created_at, updated_at
    FROM internal_contacts
    WHERE jid = ?
  `);

  const createQuery = deps.database.prepare(`
    INSERT INTO internal_contacts (jid, name, kind, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const upsertQuery = deps.database.prepare(`
    INSERT INTO internal_contacts (jid, name, kind, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(jid) DO UPDATE SET
      name = excluded.name,
      kind = excluded.kind,
      source = excluded.source,
      updated_at = excluded.updated_at
  `);

  const updateQuery = deps.database.prepare(`
    UPDATE internal_contacts
    SET name = ?, kind = ?, source = ?, updated_at = ?
    WHERE jid = ?
  `);

  const deleteQuery = deps.database.prepare(`
    DELETE FROM internal_contacts
    WHERE jid = ?
  `);

  const deleteSystemContactsBySourceExceptJidQuery = deps.database.prepare(`
    DELETE FROM internal_contacts
    WHERE kind = 'system'
      AND source = ?
      AND jid != ?
  `);

  const list = (): Result<InternalContact[], string> => {
    try {
      const rows = listQuery.all() as unknown as ContactRow[];
      return success(rows.map(toContact));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al listar contactos: ${reason}`);
    }
  };

  const findByJid = (jid: string): Result<InternalContact | null, string> => {
    try {
      const row = findByJidQuery.get(jid) as ContactRow | undefined;
      return success(row ? toContact(row) : null);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al buscar contacto: ${reason}`);
    }
  };

  const create = (
    input: CreateContactInput,
  ): Result<InternalContact, string> => {
    const validationResult = validateInput(input.jid, input.name);
    if (validationResult.isFailure) return failure(validationResult.getError());

    try {
      const now = new Date().toISOString();
      createQuery.run(
        input.jid.trim(),
        input.name.trim(),
        input.kind ?? "manual",
        input.source ?? null,
        now,
        now,
      );

      const contactResult = findByJid(input.jid.trim());
      if (contactResult.isFailure) return failure(contactResult.getError());
      if (!contactResult.getValue()) return failure("Contacto no encontrado");
      return success(contactResult.getValue()!);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (reason.includes("UNIQUE")) {
        return failure("Ya existe un contacto con ese JID");
      }
      return failure(`Error al crear contacto: ${reason}`);
    }
  };

  const upsert = (
    input: CreateContactInput,
  ): Result<InternalContact, string> => {
    const validationResult = validateInput(input.jid, input.name);
    if (validationResult.isFailure) return failure(validationResult.getError());

    try {
      const existingResult = findByJid(input.jid.trim());
      if (existingResult.isFailure) return failure(existingResult.getError());

      const now = new Date().toISOString();
      const createdAt = existingResult.getValue()?.createdAt ?? now;

      upsertQuery.run(
        input.jid.trim(),
        input.name.trim(),
        input.kind ?? existingResult.getValue()?.kind ?? "manual",
        input.source ?? existingResult.getValue()?.source ?? null,
        createdAt,
        now,
      );

      const contactResult = findByJid(input.jid.trim());
      if (contactResult.isFailure) return failure(contactResult.getError());
      if (!contactResult.getValue()) return failure("Contacto no encontrado");
      return success(contactResult.getValue()!);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al guardar contacto: ${reason}`);
    }
  };

  const update = (
    jid: string,
    input: UpdateContactInput,
  ): Result<InternalContact, string> => {
    const validationResult = validateInput(jid, input.name);
    if (validationResult.isFailure) return failure(validationResult.getError());

    const currentResult = findByJid(jid.trim());
    if (currentResult.isFailure) return failure(currentResult.getError());

    const current = currentResult.getValue();
    if (!current) return failure("Contacto no encontrado");

    try {
      updateQuery.run(
        input.name.trim(),
        input.kind ?? current.kind,
        input.source ?? current.source,
        new Date().toISOString(),
        jid.trim(),
      );

      const contactResult = findByJid(jid.trim());
      if (contactResult.isFailure) return failure(contactResult.getError());
      if (!contactResult.getValue()) return failure("Contacto no encontrado");
      return success(contactResult.getValue()!);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al actualizar contacto: ${reason}`);
    }
  };

  const remove = (jid: string): Result<void, string> => {
    try {
      const result = deleteQuery.run(jid.trim());
      if (result.changes === 0) return failure("Contacto no encontrado");
      return success(undefined);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al eliminar contacto: ${reason}`);
    }
  };

  const deleteSystemContactsBySourceExceptJid = (
    input: DeleteSystemContactsBySourceExceptJidInput,
  ): Result<number, string> => {
    return deleteSystemContactsBySourceExceptJids({
      source: input.source,
      keepJids: [input.keepJid],
    });
  };

  const deleteSystemContactsBySourceExceptJids = (
    input: DeleteSystemContactsBySourceExceptJidsInput,
  ): Result<number, string> => {
    if (!input.source.trim()) {
      return failure("La fuente es obligatoria");
    }

    const keepJids = Array.from(
      new Set(
        input.keepJids.map((jid) => jid.trim()).filter((jid) => jid.length > 0),
      ),
    );

    try {
      const source = input.source.trim();
      const result = keepJids.length === 0
        ? deps.database.prepare(`
          DELETE FROM internal_contacts
          WHERE kind = 'system'
            AND source = ?
        `).run(source)
        : deps.database.prepare(`
          DELETE FROM internal_contacts
          WHERE kind = 'system'
            AND source = ?
            AND jid NOT IN (${keepJids.map(() => "?").join(", ")})
        `).run(source, ...keepJids);

      return success(Number(result.changes));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al eliminar contactos del sistema: ${reason}`);
    }
  };

  return {
    list,
    findByJid,
    create,
    upsert,
    update,
    deleteSystemContactsBySourceExceptJid,
    deleteSystemContactsBySourceExceptJids,
    delete: remove,
  };
};

export type ContactsRepository = ReturnType<typeof makeContactsRepository>;
