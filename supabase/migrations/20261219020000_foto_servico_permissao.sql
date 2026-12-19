-- Libera o dono a salvar a foto do servico (faltou na migration de fotos de servico:
-- a tabela usa permissao por coluna e image_path ficou de fora -> "sem permissao").
grant insert(image_path), update(image_path) on public.services to authenticated;
