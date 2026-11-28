import type { Database } from '../types/management.types.ts';
import { RecommendationsRepository } from '../repositories/recommendations.repository.ts';
import { buildProfile, rankConcerts } from './recommendation-scoring.service.ts';
import type { PreferencesPatch } from '../validators/recommendations.schemas.ts';

/**
 * Servicio de recomendaciones personalizadas (Venti Discover).
 * Las lecturas son estrictamente de solo lectura y sin efectos secundarios en notificaciones o bloqueos.
 */
export class RecommendationsService {
    constructor(private readonly database: Database) {}
    preferences(userId: string) { return this.database.read(repo => new RecommendationsRepository(repo.connection).preferences(userId)); }
    setPreference(userId: string, patch: PreferencesPatch) {
        return this.database.transaction(repo => new RecommendationsRepository(repo.connection).setPreference(userId, patch));
    }
    /** Calcula conciertos recomendados en base al historial del usuario sin mutar la base de datos. */
    async recommendations(userId: string, limit: number) {
        return this.database.read(async db => {
            const repo = new RecommendationsRepository(db.connection);
            if (!(await repo.preferences(userId)).recommendations_enabled) return { enabled: false, recommendations: [] };
            const history = await repo.history(userId), candidates = await repo.candidates(userId);
            const ids = [...new Set([...history, ...candidates].map(concert => concert.id))];
            const links = await repo.links(ids);
            const ranked = rankConcerts(candidates, buildProfile(history, links), links, limit);
            const details = await repo.details(ranked.map(item => item.concert));
            return { enabled: true, recommendations: ranked.map((item, index) => ({ concert: details[index], reason: item.reason })) };
        });
    }
}
