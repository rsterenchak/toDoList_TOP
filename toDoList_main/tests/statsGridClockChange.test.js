import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildContributionsGrid } from '../src/toDoRow.js';

// The stats grid used to count days by dividing the time between two midnights
// by 24 hours and rounding down. That time is an hour short once the clocks
// have gone forward, so every later Sunday lost a day and was drawn over the
// Sunday before it. In Los Angeles the clocks go forward on March 14, 2027 and
// March 8, 2026, and back on November 2, 2025.

const GUTTER = 14;
const STEP = 18;
const MS_PER_DAY = 86400000;

// Day number from the calendar date alone, so no clock change can touch it.
function dayNumber(date) {
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY;
}

// Number of the Sunday-first week a date is in. January 4, 1970 was a Sunday.
function weekNumber(date) {
    return Math.floor((dayNumber(date) - 3) / 7);
}

function dailyDates(first, last) {
    const dates = [];
    const d = new Date(first);
    while (d <= last) {
        dates.push(new Date(d));
        d.setDate(d.getDate() + 1);
    }
    return dates;
}

function thirtyDaysTo(today) {
    const first = new Date(today);
    first.setDate(first.getDate() - 29);
    return dailyDates(first, today);
}

// Draws the grid of a daily series read at noon on its last day.
function drawGrid(dates) {
    const today = dates[dates.length - 1];
    vi.setSystemTime(new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12));
    const svg = buildContributionsGrid({ expectedDates: dates, hits: new Set() }).querySelector('svg');
    const width = Number(svg.getAttribute('width'));
    return {
        // The width is 14 + columns * 18 - 4 + 24.
        columns: (width - 34) / STEP,
        squares: Array.from(svg.querySelectorAll('rect')).map(rect => ({
            col: (Number(rect.getAttribute('x')) - GUTTER) / STEP,
            row: (Number(rect.getAttribute('y')) - GUTTER) / STEP,
            isToday: rect.getAttribute('class').includes('statsCellToday'),
        })),
        // The month labels are the ones on the top line.
        months: Array.from(svg.querySelectorAll('text'))
            .filter(text => text.getAttribute('y') === '10')
            .map(text => ({
                col: (Number(text.getAttribute('x')) - GUTTER) / STEP,
                text: text.textContent,
            })),
    };
}

function expectEverySquareInItsWeek(dates) {
    const { columns, squares } = drawGrid(dates);
    const firstWeek = weekNumber(dates[0]);
    const lastDate = dates[dates.length - 1];

    expect(squares.map(({ col, row }) => ({ col, row }))).toEqual(
        dates.map(d => ({ col: weekNumber(d) - firstWeek, row: d.getDay() }))
    );
    expect(new Set(squares.map(s => s.col + ',' + s.row)).size).toBe(dates.length);

    expect(columns).toBe(weekNumber(lastDate) - firstWeek + 1);
    expect(squares.filter(s => s.isToday)).toEqual([
        { col: columns - 1, row: lastDate.getDay(), isToday: true },
    ]);
}

function monthName(year, month) {
    return new Date(year, month, 1).toLocaleString(undefined, { month: 'short' });
}

describe('stats grid across a clock change', () => {
    let savedTZ;

    beforeEach(() => {
        savedTZ = process.env.TZ;
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        // Assigning undefined would store the text "undefined".
        if (savedTZ === undefined) delete process.env.TZ;
        else process.env.TZ = savedTZ;
    });

    [
        { zone: 'America/Los_Angeles', winter: 480, summer: 420 },
        { zone: 'UTC', winter: 0, summer: 0 },
    ].forEach(({ zone, winter, summer }) => {
        describe('in ' + zone, () => {
            beforeEach(() => {
                process.env.TZ = zone;
                // Guards the test itself: the zone really took effect.
                expect(new Date(2027, 2, 14).getTimezoneOffset()).toBe(winter);
                expect(new Date(2027, 2, 15).getTimezoneOffset()).toBe(summer);
            });

            [
                { name: 'March 21, 2027, a Sunday', month: 2, day: 21 },
                { name: 'March 24, 2027', month: 2, day: 24 },
                { name: 'April 4, 2027, a Sunday', month: 3, day: 4 },
            ].forEach(({ name, month, day }) => {
                it('puts the 30 days up to ' + name + ' in their own weeks', () => {
                    expectEverySquareInItsWeek(thirtyDaysTo(new Date(2027, month, day)));
                });
            });

            it('draws a 30 day grid that crosses no change in its own weeks', () => {
                // January 22 to February 20, 2027: a Friday to a Saturday.
                const dates = thirtyDaysTo(new Date(2027, 1, 20));
                expectEverySquareInItsWeek(dates);
                const { columns, months } = drawGrid(dates);
                expect(columns).toBe(5);
                expect(months).toEqual([
                    { col: 0, text: monthName(2027, 0) },
                    { col: 3, text: monthName(2027, 1) },
                ]);
            });

            it('labels a month that starts on a Sunday over its first week', () => {
                const dates = dailyDates(new Date(2025, 8, 1), new Date(2026, 2, 4));
                expectEverySquareInItsWeek(dates);

                // Columns start on August 31, 2025. February 1 and March 1,
                // 2026 are Sundays, 22 and 26 weeks later.
                expect(drawGrid(dates).months).toEqual([
                    { col: 0, text: monthName(2025, 7) },
                    { col: 1, text: monthName(2025, 8) },
                    { col: 5, text: monthName(2025, 9) },
                    { col: 9, text: monthName(2025, 10) },
                    { col: 14, text: monthName(2025, 11) },
                    { col: 18, text: monthName(2026, 0) },
                    { col: 22, text: monthName(2026, 1) },
                    { col: 26, text: monthName(2026, 2) },
                ]);
            });
        });
    });
});
