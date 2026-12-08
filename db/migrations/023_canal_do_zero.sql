-- Canal criado do zero (não importado): o Designer faz foto de perfil e banner.
-- Guardado para o piloto automático fazer depois, se na hora não havia API de imagem.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS do_zero boolean NOT NULL DEFAULT false;
-- canais que já existiam e ainda não têm identidade: tratados como criados do zero
UPDATE channels c SET do_zero = true
 WHERE NOT EXISTS (SELECT 1 FROM channel_branding b WHERE b.channel_id = c.id);
