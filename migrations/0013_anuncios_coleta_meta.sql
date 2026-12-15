CREATE TABLE `coleta_registro` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`integracao_id` text NOT NULL,
	`quando` text NOT NULL,
	`resultado` text NOT NULL,
	`motivo` text,
	FOREIGN KEY (`integracao_id`) REFERENCES `integracao`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `metrica_anuncio_dia` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`integracao_id` text NOT NULL,
	`dia` text NOT NULL,
	`campanha_id` text NOT NULL,
	`campanha_nome` text,
	`gasto_centavos` integer NOT NULL,
	`impressoes` integer NOT NULL,
	`cliques` integer NOT NULL,
	`resultados` integer,
	`tipo_resultado` text,
	`custo_por_resultado_centavos` integer,
	`coletado_em` text NOT NULL,
	FOREIGN KEY (`integracao_id`) REFERENCES `integracao`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `metrica_anuncio_dia_chave` ON `metrica_anuncio_dia` (`integracao_id`,`dia`,`campanha_id`);--> statement-breakpoint
CREATE TABLE `parametro_autonomia` (
	`id` text PRIMARY KEY NOT NULL,
	`contrato_id` text NOT NULL,
	`campanha_id` text NOT NULL,
	`verba_semanal_centavos` integer,
	`gasto_max_sem_resultado_centavos` integer,
	`custo_max_por_resultado_centavos` integer,
	`teto_remanejamento_centavos` integer,
	`metrica` text,
	`meta` text,
	`aprovado_por` text NOT NULL,
	`aprovado_em` text NOT NULL,
	FOREIGN KEY (`contrato_id`) REFERENCES `contrato`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `parametro_autonomia_contrato_campanha` ON `parametro_autonomia` (`contrato_id`,`campanha_id`);
