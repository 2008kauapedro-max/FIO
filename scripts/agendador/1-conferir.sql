-- So leitura: mostra se o "despertador" que dispara lembretes e avisos ja existe.
select jobname, schedule, active from cron.job order by jobname;
