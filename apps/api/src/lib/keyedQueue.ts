/**
 * File d'attente par clé : les tâches d'une même clé s'exécutent l'une après l'autre,
 * celles de clés différentes en parallèle.
 *
 * Sert à traiter dans l'ordre les messages d'un même client (trois messages envoyés
 * coup sur coup ne doivent pas lancer trois agents concurrents sur le même panier).
 * En mémoire : valable pour une instance. Au-delà, remplacer par un verrou partagé.
 */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(task, task);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  get size(): number {
    return this.tails.size;
  }
}
