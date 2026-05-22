import type { ContactsRepository } from "./make-contacts-repository.ts";
import { isFailure } from "../../types/result.ts";
import { syncSystemContact } from "./sync-system-contact.ts";

export interface SystemContactSync {
  syncOwnContact: (ownJid: string) => void;
  syncTargetContact: (jid: string, source: string) => void;
  syncCronRuntimeContacts: (jids: string[]) => void;
}

export const makeSystemContactSync = (
  contactsRepository: ContactsRepository,
): SystemContactSync => {
  const syncOwnContact = (ownJid: string) => {
    if (!ownJid) return;

    const result = syncSystemContact(contactsRepository, {
      jid: ownJid,
      name: "Yo",
      source: "own-account",
    });

    if (isFailure(result)) {
      console.log(`  ⚠️  No se pudo sincronizar contacto Yo: ${result.getError()}`);
      return;
    }

    const cleanupResult = contactsRepository.deleteSystemContactsBySourceExceptJid({
      source: "own-account",
      keepJid: ownJid,
    });

    if (isFailure(cleanupResult)) {
      console.log(
        `  ⚠️  No se pudieron limpiar contactos Yo obsoletos: ${cleanupResult.getError()}`,
      );
    }
  };

  const syncTargetContact = (jid: string, source: string) => {
    if (!jid) return;

    const result = syncSystemContact(contactsRepository, {
      jid,
      name: "Los Compas",
      source,
    });

    if (isFailure(result)) {
      console.log(
        `  ⚠️  No se pudo sincronizar contacto Los Compas: ${result.getError()}`,
      );
    }
  };

  const syncCronRuntimeContacts = (jids: string[]) => {
    const uniqueJids = Array.from(
      new Set(jids.map((jid) => jid.trim()).filter((jid) => jid.length > 0)),
    );

    for (const jid of uniqueJids) {
      syncTargetContact(jid, "cron-runtime");
    }

    const cleanupResult = contactsRepository.deleteSystemContactsBySourceExceptJids({
      source: "cron-runtime",
      keepJids: uniqueJids,
    });

    if (isFailure(cleanupResult)) {
      console.log(
        `  ⚠️  No se pudieron limpiar contactos cron obsoletos: ${cleanupResult.getError()}`,
      );
    }
  };

  return {
    syncOwnContact,
    syncTargetContact,
    syncCronRuntimeContacts,
  };
};
