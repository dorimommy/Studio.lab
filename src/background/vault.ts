// Extension-origin IndexedDB stays isolated from host page storage. Never copy
// stored session records to chrome.storage, DOM events, diagnostics, or UI replies.

export interface AccountVault {
  get(): Promise<any>;
  set(value: any): Promise<void>;
  delete(): Promise<void>;
}

export function createVault(indexedDB: IDBFactory | null | undefined): AccountVault {
  let pending: Promise<IDBDatabase> | null = null;

  function open(): Promise<IDBDatabase> {
    if (!indexedDB) return Promise.reject(new Error('Private account storage is unavailable.'));
    if (!pending) {
      pending = new Promise((resolve, reject) => {
        const request = indexedDB.open('studio-lab-account', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('private');
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); pending = null; };
          db.onclose = () => { pending = null; };
          resolve(db);
        };
        request.onerror = () => { pending = null; reject(new Error('Private account storage is unavailable.')); };
        request.onblocked = () => { pending = null; reject(new Error('Close other account pages and retry.')); };
      });
    }
    return pending;
  }

  async function transact<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest, retried = false): Promise<T> {
    const db = await open();
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction('private', mode);
    } catch (error: any) {
      if (!retried && error?.name === 'InvalidStateError') {
        pending = null;
        return transact(mode, operation, true);
      }
      throw new Error('Could not save the private account session.');
    }
    return new Promise((resolve, reject) => {
      const request = operation(transaction.objectStore('private'));
      let value: T;
      request.onsuccess = () => { value = request.result; };
      transaction.oncomplete = () => resolve(value);
      transaction.onabort = transaction.onerror = () => reject(new Error('Could not save the private account session.'));
    });
  }

  return Object.freeze({
    get: () => transact('readonly', store => store.get('account')),
    set: (value: any) => transact<void>('readwrite', store => store.put(value, 'account')),
    delete: () => transact<void>('readwrite', store => store.delete('account'))
  });
}
