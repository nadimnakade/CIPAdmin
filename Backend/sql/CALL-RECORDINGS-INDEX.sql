-- Optional performance index for the admin-only rolling 24-hour recording list.
-- Review maintenance window and available disk space before running on production.
IF OBJECT_ID(N'dbo.TBL_CIP_CALLER_RECORDING_INFO', N'U') IS NOT NULL
   AND NOT EXISTS (
       SELECT 1 FROM sys.indexes
       WHERE object_id = OBJECT_ID(N'dbo.TBL_CIP_CALLER_RECORDING_INFO')
         AND name = N'IX_CIP_CALLER_RECORDING_INFO_CALL_DATETIME'
   )
BEGIN
    CREATE INDEX IX_CIP_CALLER_RECORDING_INFO_CALL_DATETIME
        ON dbo.TBL_CIP_CALLER_RECORDING_INFO (REC_CALL_DATETIME DESC, REC_KEY DESC)
        INCLUDE (REC_FILE_NAME, REC_CALLER, REC_CONTACT, REC_CD_KEY);
END;
