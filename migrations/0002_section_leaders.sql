CREATE TABLE `fundraiser_section_leaders` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`section_id` text NOT NULL,
	`display_name` text NOT NULL,
	`joined_at` text NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `fundraiser_events`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`section_id`) REFERENCES `fundraiser_sections`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `section_leaders_event_idx` ON `fundraiser_section_leaders` (`event_id`,`section_id`);--> statement-breakpoint
ALTER TABLE `fundraiser_pledges` ADD `leader_id` text REFERENCES fundraiser_section_leaders(id);