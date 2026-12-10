ALTER TABLE fundraiser_events ADD online_pledges_enabled integer NOT NULL DEFAULT 0
  CHECK (online_pledges_enabled IN (0, 1));
--> statement-breakpoint
ALTER TABLE fundraiser_sections ADD kind text NOT NULL DEFAULT 'room'
  CHECK (kind IN ('room', 'audience'));
--> statement-breakpoint
CREATE UNIQUE INDEX audience_section_event_idx ON fundraiser_sections(event_id)
  WHERE kind = 'audience';
--> statement-breakpoint
ALTER TABLE fundraiser_pledges ADD donor_name text;
--> statement-breakpoint
ALTER TABLE fundraiser_pledges ADD donor_email text;
