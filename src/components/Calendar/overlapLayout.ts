import type { MeetingData } from './types';
import type { OverlapInfo } from './CalendarViewTypes';
import { timeToMinutes } from './utils';

export function computeOverlapLayers(mts: MeetingData[]): OverlapInfo[] {
  const withTime = mts
    .filter(m => m.start_time && m.end_time)
    .sort((a, b) => {
      const startDiff = timeToMinutes(a.start_time) - timeToMinutes(b.start_time);
      if (startDiff !== 0) return startDiff;
      return timeToMinutes(b.end_time) - timeToMinutes(a.end_time);
    });

  if (withTime.length === 0) return [];

  const overlaps = (a: MeetingData, b: MeetingData) => {
    const aStart = timeToMinutes(a.start_time);
    const aEnd = timeToMinutes(a.end_time);
    const bStart = timeToMinutes(b.start_time);
    const bEnd = timeToMinutes(b.end_time);
    return aStart < bEnd && aEnd > bStart;
  };

  const groups: MeetingData[][] = [];
  let currentGroup: MeetingData[] = [];
  let currentGroupEnd = -1;

  for (const meeting of withTime) {
    const startMin = timeToMinutes(meeting.start_time);
    const endMin = timeToMinutes(meeting.end_time);

    if (currentGroup.length > 0 && startMin >= currentGroupEnd) {
      groups.push(currentGroup);
      currentGroup = [];
      currentGroupEnd = -1;
    }

    currentGroup.push(meeting);
    currentGroupEnd = Math.max(currentGroupEnd, endMin);
  }

  if (currentGroup.length > 0) groups.push(currentGroup);

  const result: OverlapInfo[] = [];

  for (const group of groups) {
    if (group.length === 1) {
      result.push({ meeting: group[0], leftPct: 0, widthPct: 100, zIndex: 10, isNested: false });
      continue;
    }

    const columns: MeetingData[][] = [];
    const columnByMeetingId = new Map<string, number>();

    for (const meeting of group) {
      const startMin = timeToMinutes(meeting.start_time);
      let columnIndex = columns.findIndex(column => {
        const last = column[column.length - 1];
        return timeToMinutes(last.end_time) <= startMin;
      });

      if (columnIndex === -1) {
        columnIndex = columns.length;
        columns.push([]);
      }

      columns[columnIndex].push(meeting);
      columnByMeetingId.set(meeting.id, columnIndex);
    }

    const totalColumns = columns.length;

    for (const meeting of group) {
      const columnIndex = columnByMeetingId.get(meeting.id) ?? 0;
      let columnSpan = 1;

      for (let nextColumn = columnIndex + 1; nextColumn < totalColumns; nextColumn += 1) {
        if (columns[nextColumn].some(other => overlaps(meeting, other))) break;
        columnSpan += 1;
      }

      result.push({
        meeting,
        leftPct: (columnIndex / totalColumns) * 100,
        widthPct: (columnSpan / totalColumns) * 100,
        zIndex: 10 + columnIndex,
        isNested: false,
      });
    }
  }

  return result;
}
