CREATE TABLE `fundraiser_events` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`title` text NOT NULL,
	`starting_cents` integer NOT NULL,
	`goal_cents` integer NOT NULL,
	`mode` text NOT NULL,
	`status` text NOT NULL,
	`admin_token` text NOT NULL,
	`display_token` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "event_goals" CHECK(starting_cents >= 0 AND goal_cents > 0),
	CONSTRAINT "event_mode" CHECK(mode IN ('practice','live') AND status IN ('live','closed'))
);
--> statement-breakpoint
CREATE INDEX `events_owner_idx` ON `fundraiser_events` (`owner_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `fundraiser_pledges` (
	`id` text NOT NULL,
	`event_id` text NOT NULL,
	`section_id` text NOT NULL,
	`unit_amount_cents` integer NOT NULL,
	`quantity` integer NOT NULL,
	`total_cents` integer NOT NULL,
	`created_at` text NOT NULL,
	`created_by` text NOT NULL,
	`voided_at` text,
	`voided_by` text,
	PRIMARY KEY(`event_id`, `id`),
	FOREIGN KEY (`event_id`) REFERENCES `fundraiser_events`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`section_id`) REFERENCES `fundraiser_sections`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "pledge_amounts" CHECK(unit_amount_cents > 0 AND quantity BETWEEN 1 AND 1000 AND total_cents = unit_amount_cents * quantity),
	CONSTRAINT "pledge_void" CHECK((voided_at IS NULL AND voided_by IS NULL) OR (voided_at IS NOT NULL AND voided_by IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `pledges_event_time_idx` ON `fundraiser_pledges` (`event_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `pledges_section_time_idx` ON `fundraiser_pledges` (`event_id`,`section_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `fundraiser_sections` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`label` text NOT NULL,
	`position` integer NOT NULL,
	`token` text NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `fundraiser_events`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `section_token_idx` ON `fundraiser_sections` (`event_id`,`token`);--> statement-breakpoint
CREATE UNIQUE INDEX `section_position_idx` ON `fundraiser_sections` (`event_id`,`position`);