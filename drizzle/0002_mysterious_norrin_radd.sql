CREATE TABLE `platform_config` (
	`id` int NOT NULL,
	`pixFeeCents` int NOT NULL DEFAULT 100,
	`latestAppVersion` varchar(32),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `platform_config_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `push_broadcasts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`title` varchar(120) NOT NULL,
	`body` text NOT NULL,
	`targetCount` int NOT NULL DEFAULT 0,
	`sentCount` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `push_broadcasts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `charges` ADD `feeCents` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `charges` ADD `totalAmountCents` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `whatsapp` varchar(32);--> statement-breakpoint
ALTER TABLE `users` ADD `passwordHash` varchar(256);--> statement-breakpoint
ALTER TABLE `users` ADD `isBlocked` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `appVersion` varchar(32);--> statement-breakpoint
ALTER TABLE `users` ADD `expoPushToken` varchar(255);--> statement-breakpoint
ALTER TABLE `users` ADD `lastSeenAt` timestamp;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_whatsapp_unique` UNIQUE(`whatsapp`);