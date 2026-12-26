CREATE TABLE `charges` (
	`id` varchar(64) NOT NULL,
	`userId` int NOT NULL,
	`amountCents` int NOT NULL,
	`method` enum('pix','cash') NOT NULL,
	`status` enum('pending','paid','canceled','expired','refunded') NOT NULL,
	`appName` varchar(64),
	`sourcePackage` varchar(160),
	`splitPart` int,
	`splitGroupId` varchar(64),
	`mpOrderId` varchar(96),
	`mpPaymentId` varchar(96),
	`mpStatus` varchar(64),
	`mpStatusDetail` varchar(96),
	`qrData` text,
	`expiresAt` timestamp,
	`paidAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `charges_id` PRIMARY KEY(`id`),
	CONSTRAINT `charges_mpOrderId_unique` UNIQUE(`mpOrderId`)
);
--> statement-breakpoint
CREATE TABLE `driver_settings` (
	`userId` int NOT NULL,
	`enabledAppsJson` text NOT NULL,
	`dailyGoalCents` int,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `driver_settings_userId` PRIMARY KEY(`userId`)
);
--> statement-breakpoint
CREATE TABLE `mp_accounts` (
	`userId` int NOT NULL,
	`mpUserId` varchar(64) NOT NULL,
	`mpEmail` varchar(320),
	`mpNickname` varchar(128),
	`publicKey` varchar(256),
	`scope` varchar(256),
	`liveMode` int NOT NULL DEFAULT 1,
	`accessTokenEncrypted` text NOT NULL,
	`refreshTokenEncrypted` text,
	`expiresAt` timestamp NOT NULL,
	`storeId` varchar(64),
	`externalStoreId` varchar(64),
	`posId` varchar(64),
	`externalPosId` varchar(64),
	`status` enum('connected','disconnected','error') NOT NULL DEFAULT 'connected',
	`connectedAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `mp_accounts_userId` PRIMARY KEY(`userId`)
);
--> statement-breakpoint
CREATE TABLE `mp_oauth_states` (
	`state` varchar(128) NOT NULL,
	`userId` int NOT NULL,
	`platform` varchar(16) NOT NULL,
	`returnOrigin` varchar(512),
	`expiresAt` timestamp NOT NULL,
	`consumedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `mp_oauth_states_state` PRIMARY KEY(`state`)
);
--> statement-breakpoint
CREATE TABLE `mp_webhook_events` (
	`id` int AUTO_INCREMENT NOT NULL,
	`requestId` varchar(128),
	`topic` varchar(64) NOT NULL,
	`action` varchar(64),
	`resourceId` varchar(128) NOT NULL,
	`mpUserId` varchar(64),
	`signatureValid` int NOT NULL,
	`processedStatus` varchar(64) NOT NULL,
	`receivedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `mp_webhook_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `charges_user_status_idx` ON `charges` (`userId`,`status`);--> statement-breakpoint
CREATE INDEX `charges_user_paid_at_idx` ON `charges` (`userId`,`paidAt`);--> statement-breakpoint
CREATE INDEX `mp_accounts_mp_user_idx` ON `mp_accounts` (`mpUserId`);--> statement-breakpoint
CREATE INDEX `mp_oauth_states_user_idx` ON `mp_oauth_states` (`userId`);--> statement-breakpoint
CREATE INDEX `mp_webhook_events_resource_idx` ON `mp_webhook_events` (`resourceId`);