CREATE TABLE `alerta` (
	`id` text PRIMARY KEY NOT NULL,
	`tipo` text NOT NULL CHECK (`tipo` IN ('gasto_acima_previsto', 'gasto_sem_resultado', 'custo_acima_maximo')),
	`contrato_id` text NOT NULL,
	`campanha_id` text NOT NULL,
	`campanha_nome` text,
	`valor_centavos` integer NOT NULL,
	`limite_centavos` integer NOT NULL,
	`janela_de` text NOT NULL,
	`janela_ate` text NOT NULL,
	`criado_em` text NOT NULL,
	`atualizado_em` text NOT NULL,
	`resolvido_em` text,
	`resolvido_por` text,
	`nota_resolucao` text,
	FOREIGN KEY (`contrato_id`) REFERENCES `contrato`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `alerta_aberto_unico` ON `alerta` (`contrato_id`,`campanha_id`,`tipo`) WHERE `resolvido_em` IS NULL;
--> statement-breakpoint
CREATE INDEX `alerta_contrato` ON `alerta` (`contrato_id`);
--> statement-breakpoint
CREATE TRIGGER `alerta_sem_delete` BEFORE DELETE ON `alerta` BEGIN SELECT RAISE(ABORT, 'alerta nao pode ser apagado'); END;
--> statement-breakpoint
CREATE TRIGGER `alerta_resolvido_imutavel` BEFORE UPDATE ON `alerta` WHEN OLD.resolvido_em IS NOT NULL BEGIN SELECT RAISE(ABORT, 'alerta resolvido nao pode ser alterado'); END;
--> statement-breakpoint
CREATE TRIGGER `alerta_identidade_fixa` BEFORE UPDATE ON `alerta` WHEN NEW.tipo <> OLD.tipo OR NEW.contrato_id <> OLD.contrato_id OR NEW.campanha_id <> OLD.campanha_id OR NEW.criado_em <> OLD.criado_em BEGIN SELECT RAISE(ABORT, 'identidade do alerta nao muda'); END;
