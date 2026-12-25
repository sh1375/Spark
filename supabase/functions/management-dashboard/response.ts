import { projectRows, projectScalars, responseRecord } from "../_shared/responseProjection.ts";

// Keep the browser's existing typed read model without forwarding arbitrary
// columns or future nested fields produced by the service-role RPC.
export function dashboardSummary(input: unknown) {
  const row = responseRecord(input);
  if (!row) return null;
  return {
    ...projectScalars(row, ["generated_at", "timezone"]),
    stats: projectScalars(row.stats, ["total_tasks", "today_tasks", "in_progress_tasks",
      "completed_tasks", "overdue_tasks", "urgent_tasks", "active_meetings", "total_meetings",
      "total_decisions", "completion_rate"]),
    status_distribution: projectRows(row.status_distribution, ["status", "count"]),
    task_trend: projectRows(row.task_trend, ["month_start", "completed", "in_progress", "overdue", "total"]),
    unit_performance: projectRows(row.unit_performance, ["unit_id", "unit_name", "decision_count", "progress_percent"]),
    recent_meetings: projectRows(row.recent_meetings, ["id", "subject", "meeting_date", "start_time", "status", "status_type", "priority"]),
    important_tasks: projectRows(row.important_tasks, ["id", "title", "status", "dashboard_status", "priority", "assignee", "due_local_date"]),
    today_schedule: projectRows(row.today_schedule, ["id", "subject", "start_time", "location", "is_online", "status_type"]),
    deadline_alerts: projectRows(row.deadline_alerts, ["id", "source", "title", "due_date", "days_remaining", "priority", "minute_id"]),
  };
}

export function dashboardDecisions(input: unknown) {
  return projectRows(input, ["id", "decision_group_id", "minute_id", "title", "description", "status",
    "progress_percent", "priority", "due_date", "unit_id", "unit_name", "updated_at"]);
}
