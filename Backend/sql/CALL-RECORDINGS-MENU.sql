-- Register the admin-only Call Recordings page in Menu Master.
-- Idempotent; review and run on the target CIP database during deployment.
SET NOCOUNT ON;

DECLARE @parent int = (
    SELECT TOP (1) MENU_ID FROM dbo.TBL_CIP_MENU_MASTER
    WHERE MENU_LABEL = N'Reports' AND PARENT_ID IS NULL
    ORDER BY MENU_ID
);
IF @parent IS NULL THROW 50001, 'Reports menu group was not found.', 1;

DECLARE @menuId int = (
    SELECT TOP (1) MENU_ID FROM dbo.TBL_CIP_MENU_MASTER
    WHERE MENU_PATH = N'/call-recordings'
    ORDER BY MENU_ID
);

IF @menuId IS NULL
BEGIN
    INSERT dbo.TBL_CIP_MENU_MASTER
        (MENU_LABEL, MENU_PATH, PARENT_ID, ICON, SORT_ORDER, IS_ACTIVE)
    VALUES (N'Call Recordings', N'/call-recordings', @parent, N'phoneCall', 40, 1);
    SET @menuId = SCOPE_IDENTITY();
END
ELSE
    UPDATE dbo.TBL_CIP_MENU_MASTER
    SET MENU_LABEL = N'Call Recordings', PARENT_ID = @parent, ICON = N'phoneCall', IS_ACTIVE = 1
    WHERE MENU_ID = @menuId;

INSERT dbo.TBL_CIP_ROLE_MENU (ROLE_ID, MENU_ID)
SELECT r.ROLE_ID, @menuId
FROM dbo.TBL_CIP_ROLE_MASTER r
WHERE r.ROLE_ID IN (1, 2)
  AND NOT EXISTS (SELECT 1 FROM dbo.TBL_CIP_ROLE_MENU rm
                  WHERE rm.ROLE_ID = r.ROLE_ID AND rm.MENU_ID = @menuId);

DELETE FROM dbo.TBL_CIP_ROLE_MENU
WHERE MENU_ID = @menuId AND ROLE_ID NOT IN (1, 2);
