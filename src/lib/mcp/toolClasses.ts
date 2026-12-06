/**
 * Every MCP tool, by what a call can do. The table is exhaustive on purpose:
 * toolClasses.test.ts fails on a tool in TOOLS that is missing here, so a new
 * tool cannot reach the agent without someone deciding which row it is on.
 *
 * - read: looks at the project, the stores or the app. Changes nothing.
 * - local_edit: changes the open project or this machine's own data, and the
 *   editor's undo or the user's next look can put it right. Nothing leaves the
 *   machine except text the user's own translation engine reads.
 * - external: sends something to another party or makes it public: a store, a
 *   website, a cloud copy, a share link, a live room, an account sync.
 * - destructive: removes or replaces what the user made.
 *
 * What the app's own agent may do with the last two is decided here, never by
 * the model: a call waits for the user's click in an app dialog (see
 * runWithApproval in desktopMcpServer.ts), and `confirmed` or `expectedPlan`
 * in the arguments are not read as consent.
 */
export type ToolClass = 'read' | 'local_edit' | 'external' | 'destructive';

export const TOOL_CLASSES: Readonly<Record<string, ToolClass>> = {
  // Reads
  list_artboards: 'read',
  get_artboard: 'read',
  measure_element: 'read',
  list_preview_scenes: 'read',
  get_preview_timeline: 'read',
  list_recordings: 'read',
  list_capture_devices: 'read',
  list_locales: 'read',
  list_supported_locales: 'read',
  list_translations: 'read',
  export_translations_csv: 'read',
  list_templates: 'read',
  get_template: 'read',
  list_projects: 'read',
  list_project_versions: 'read',
  list_ai_runs: 'read',
  get_website_draft: 'read',
  get_project_sync_status: 'read',
  list_library: 'read',
  list_fonts: 'read',
  list_assets: 'read',
  get_store_overview: 'read',
  get_store_metrics: 'read',
  list_store_reviews: 'read',
  list_store_insights: 'read',
  get_store_listing: 'read',
  list_store_events: 'read',
  list_store_keywords: 'read',
  get_competitor_tracking: 'read',
  get_keyword_tracking: 'read',
  get_store_listing_drafts: 'read',
  list_review_tags: 'read',
  list_review_reply_templates: 'read',

  // Local edits (undoable, or a local draft the user reviews before anything is sent)
  create_artboard: 'local_edit',
  set_active_artboard: 'local_edit',
  update_artboard: 'local_edit',
  duplicate_artboard: 'local_edit',
  add_preview_scene: 'local_edit',
  set_animation: 'local_edit',
  set_preview_duration: 'local_edit',
  upload_recording: 'local_edit',
  capture_screenshot: 'local_edit',
  add_element: 'local_edit',
  add_elements: 'local_edit',
  update_element: 'local_edit',
  reorder_element: 'local_edit',
  group_elements: 'local_edit',
  transform_elements: 'local_edit',
  align_elements: 'local_edit',
  distribute_elements: 'local_edit',
  set_background: 'local_edit',
  set_locale: 'local_edit',
  set_localized_text: 'local_edit',
  set_localized_texts: 'local_edit',
  add_locales: 'local_edit',
  set_base_locale: 'local_edit',
  translate_locales: 'local_edit',
  import_translations_csv: 'local_edit',
  set_locale_override: 'local_edit',
  create_project_from_template: 'local_edit',
  open_project: 'local_edit',
  rename_project: 'local_edit',
  export_png: 'local_edit',
  export_all: 'local_edit',
  upload_asset: 'local_edit',
  import_project_image: 'local_edit',
  create_website_draft: 'local_edit',
  update_website_draft: 'local_edit',
  pause_project_account_sync: 'local_edit',
  resume_project_account_sync: 'local_edit',
  set_competitor_countries: 'local_edit',
  update_store_listing_drafts: 'local_edit',
  track_store_keywords: 'local_edit',
  untrack_store_keyword: 'local_edit',
  change_review_tag: 'local_edit',
  set_store_review_tag: 'local_edit',
  change_review_reply_template: 'local_edit',
  prepare_store_review_reply: 'local_edit',
  set_store_review_done: 'local_edit',

  // Sent out or made public
  publish_website_draft: 'external',
  translate_website_draft: 'external',
  request_project_account_sync: 'external',
  create_project_cloud_copy: 'external',
  set_cloud_project_sharing: 'external',
  start_project_collaboration: 'external',
  stop_project_collaboration: 'external',
  apply_store_listing_drafts: 'external',
  send_prepared_store_review_reply: 'external',

  // Removes or replaces the user's work
  delete_artboard: 'destructive',
  delete_element: 'destructive',
  delete_asset: 'destructive',
  remove_locales: 'destructive',
  reset_locale_overrides: 'destructive',
  apply_template: 'destructive',
  restore_project_version: 'destructive',
};

/** The tools the app's agent can only run with the user's click in an app dialog. */
export function approvalRequired(name: string): boolean {
  const kind = TOOL_CLASSES[name];
  // A tool nobody classified is held, never waved through.
  return kind === undefined || kind === 'external' || kind === 'destructive';
}

/** The tools no call may run without that click, for the Rust budget list and the tests. */
export const APPROVAL_TOOLS: readonly string[] = Object.entries(TOOL_CLASSES)
  .filter(([, kind]) => kind === 'external' || kind === 'destructive')
  .map(([name]) => name);
