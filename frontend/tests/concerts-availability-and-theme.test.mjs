import test from 'node:test';
import assert from 'node:assert/strict';
import { concertEffectiveEndMs, isConcertAvailableInCatalog } from '../src/features/concerts/availability.ts';
import { otherTheme, resolveTheme } from '../src/components/ui/themePreference.ts';

test('isConcertAvailableInCatalog conserva futuros y vigentes y oculta vencidos o no publicados', () => {
    const now = Date.UTC(2026, 10, 28, 20, 0, 0);

    // Futuro sin fecha de fin
    assert.equal(
        isConcertAvailableInCatalog(
            { status: 'PUBLISHED', start_datetime: new Date(now + 3600_000).toISOString(), end_datetime: null },
            now,
        ),
        true,
    );

    // En curso vigente (empezó hace 30m, finaliza dentro de 90m)
    assert.equal(
        isConcertAvailableInCatalog(
            {
                status: 'PUBLISHED',
                start_datetime: new Date(now - 1800_000).toISOString(),
                end_datetime: new Date(now + 5400_000).toISOString(),
            },
            now,
        ),
        true,
    );

    // Finalizado (end_datetime ya pasó)
    assert.equal(
        isConcertAvailableInCatalog(
            {
                status: 'PUBLISHED',
                start_datetime: new Date(now - 7200_000).toISOString(),
                end_datetime: new Date(now - 1000).toISOString(),
            },
            now,
        ),
        false,
    );

    // Finalizado sin end_datetime (start_datetime ya pasó)
    assert.equal(
        isConcertAvailableInCatalog(
            { status: 'PUBLISHED', start_datetime: new Date(now - 1000).toISOString(), end_datetime: null },
            now,
        ),
        false,
    );

    // Cancelado o finalizado por estado aunque tenga fecha futura
    assert.equal(
        isConcertAvailableInCatalog(
            { status: 'CANCELLED', start_datetime: new Date(now + 86400_000).toISOString(), end_datetime: null },
            now,
        ),
        false,
    );
    assert.equal(
        isConcertAvailableInCatalog(
            { status: 'FINISHED', start_datetime: new Date(now + 86400_000).toISOString(), end_datetime: null },
            now,
        ),
        false,
    );

    // concertEffectiveEndMs ignora end_datetime inválido o anterior al inicio
    const startMs = now + 3600_000;
    assert.equal(
        concertEffectiveEndMs({
            start_datetime: new Date(startMs).toISOString(),
            end_datetime: new Date(now).toISOString(),
        }),
        startMs,
    );
});

test('themePreference alterna y resuelve tema guardado o del sistema sin perder reactividad', () => {
    assert.equal(otherTheme('dark'), 'light');
    assert.equal(otherTheme('light'), 'dark');
    assert.equal(resolveTheme('light', false), 'light');
    assert.equal(resolveTheme('dark', true), 'dark');
    assert.equal(resolveTheme(null, true), 'light');
    assert.equal(resolveTheme(null, false), 'dark');
});

