# Home Assistant event mapping

This plugin prioritizes these fields when generating the inbound summary text:

1. `event.data.message`
2. `event.data.title` + `event.data.summary`
3. `event.data.service` + `event.data.entity_id`
4. `event.data.name` + `event.data.state`
5. fallback: compact JSON summary

Default subscribed event type: `openclaw_notify`.

When duplicate events repeat inside the configured dedupe window, duplicates are dropped.
