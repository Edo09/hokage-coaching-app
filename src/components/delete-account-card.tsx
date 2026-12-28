import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ScrollView as RNScrollView } from "react-native";

import { SettingsRow } from "@/src/components/settings-row";
import { BottomSheet, Button, Card, Input, PosterText, useToast } from "@/src/components/ui";
import { useDeleteAccount } from "@/src/hooks/use-delete-account";
import { useKeyboardHeight } from "@/src/hooks/use-keyboard-height";
import { usePremiumAccess } from "@/src/hooks/use-premium-access";
import { useAccessClock } from "@/src/lib/access-clock";
import type { DeleteAccountFailure } from "@/src/lib/delete-account";
import { useIsOnline } from "@/src/lib/online";
import { purchases } from "@/src/lib/purchases";
import { ScrollView, Text, View } from "@/src/tw";
import { storeMayCharge } from "@/src/utils/subscription";

type FormProps = {
  password: string;
  onPasswordChange: (text: string) => void;
  /** Why the last try did not delete it; null before it and while typing. */
  failure: DeleteAccountFailure | null;
  deleting: boolean;
  online: boolean;
  /** The store may charge this client again: say so before they delete. */
  charges: boolean;
  /** Opens the store's subscriptions; null where this device cannot. */
  onManage: (() => void) | null;
  /** The store's page did not open. */
  manageFailed: boolean;
  onDelete: () => void;
  onCancel: () => void;
};

/**
 * The sheet's content: what is deleted, what is kept, whether the store keeps
 * charging, and the password. Presentational, so the states can be looked at
 * without a server: DeleteAccountBody below feeds it.
 */
export function DeleteAccountForm({
  password,
  onPasswordChange,
  failure,
  deleting,
  online,
  charges,
  onManage,
  manageFailed,
  onDelete,
  onCancel,
}: FormProps) {
  const { t } = useTranslation();

  // The keyboard takes the sheet's height from the bottom, where the password
  // and the button are: bring them back into view.
  const scrollRef = useRef<RNScrollView>(null);
  const keyboard = useKeyboardHeight();
  useEffect(() => {
    if (keyboard > 0) {
      requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    }
  }, [keyboard]);

  const passwordError =
    failure === "wrong_password"
      ? t("deleteAccount.wrongPassword")
      : failure === "too_many_attempts"
        ? t("deleteAccount.tooManyAttempts")
        : undefined;

  return (
    <ScrollView
      ref={scrollRef}
      keyboardShouldPersistTaps="handled"
      bounces={false}
      contentContainerClassName="gap-4 px-5 pb-2 pt-4"
    >
      <View className="gap-1.5">
        <PosterText size={22}>{t("deleteAccount.action")}</PosterText>
        <Text className="text-[14px] text-content-secondary">{t("deleteAccount.body")}</Text>
        <Text className="text-[14px] text-content-secondary">{t("deleteAccount.kept")}</Text>
      </View>

      {charges && (
        <View className="gap-2 rounded-2xl bg-warning-soft p-3.5">
          <Text className="text-[14px] font-bold text-warning">{t("deleteAccount.chargesTitle")}</Text>
          <Text className="text-[14px] text-content-primary">{t("deleteAccount.chargesBody")}</Text>
          {onManage != null && (
            <Button variant="secondary" size="sm" disabled={deleting} onPress={onManage} className="mt-1">
              {t("premium.card.manage")}
            </Button>
          )}
          {manageFailed && (
            <Text className="text-xs text-error" accessibilityLiveRegion="polite">
              {t("common.somethingWentWrong")}
            </Text>
          )}
        </View>
      )}

      <View className="gap-1.5">
        <Input
          label={t("deleteAccount.passwordLabel")}
          accessibilityLabel={t("deleteAccount.passwordLabel")}
          placeholder={t("auth.enterPassword")}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="current-password"
          editable={!deleting}
          value={password}
          onChangeText={onPasswordChange}
          error={passwordError}
        />
        {failure === "wrong_password" && (
          <Text className="text-xs text-content-tertiary">{t("auth.forgotPasswordHint")}</Text>
        )}
      </View>

      <View className="gap-2.5">
        {(failure === "failed" || failure === "offline") && (
          <Text className="text-[14px] font-semibold text-error" accessibilityLiveRegion="polite">
            {t(failure === "offline" ? "common.requiresInternet" : "deleteAccount.failed")}
          </Text>
        )}
        <Button
          variant="destructive"
          size="lg"
          loading={deleting}
          disabled={!online || password === ""}
          onPress={onDelete}
        >
          {t("deleteAccount.action")}
        </Button>
        {!online && failure !== "offline" && (
          <Text className="text-center text-xs text-content-tertiary">{t("common.requiresInternet")}</Text>
        )}
        <Button variant="secondary" size="lg" disabled={deleting} onPress={onCancel}>
          {t("common.cancel")}
        </Button>
      </View>
    </ScrollView>
  );
}

type BodyProps = {
  charges: boolean;
  deleting: boolean;
  onDelete: (password: string) => Promise<DeleteAccountFailure | null>;
  onCancel: () => void;
};

function DeleteAccountBody({ charges, deleting, onDelete, onCancel }: BodyProps) {
  const online = useIsOnline();
  const [password, setPassword] = useState("");
  const [failure, setFailure] = useState<DeleteAccountFailure | null>(null);
  const [manageFailed, setManageFailed] = useState(false);

  const manage = async () => {
    setManageFailed(false);
    if ((await purchases.manage()) === "unavailable") setManageFailed(true);
  };

  const submit = async () => {
    setFailure(null);
    setFailure(await onDelete(password));
  };

  return (
    <DeleteAccountForm
      password={password}
      onPasswordChange={(text) => {
        setPassword(text);
        if (failure != null) setFailure(null);
      }}
      failure={failure}
      deleting={deleting}
      online={online}
      charges={charges}
      onManage={purchases.available ? () => void manage() : null}
      manageFailed={manageFailed}
      onDelete={() => void submit()}
      onCancel={onCancel}
    />
  );
}

/**
 * Configuración's last row, «Eliminar mi cuenta», and its sheet. Not for the
 * coach, whose account is the whole app: the server refuses it too.
 */
export function DeleteAccountCard() {
  const { t } = useTranslation();
  const toast = useToast();
  const { access, loading } = usePremiumAccess();
  const now = useAccessClock();
  const { remove, deleting } = useDeleteAccount();
  const [open, setOpen] = useState(false);
  // Each opening starts with an empty password and no error.
  const [opens, setOpens] = useState(0);

  if (loading || access?.source === "coach") return null;

  // Not while it is deleting: the answer has to find the sheet there.
  const close = () => {
    if (!deleting) setOpen(false);
  };

  return (
    <Card className="py-0">
      <SettingsRow
        icon="trash-outline"
        label={t("deleteAccount.action")}
        value=""
        onPress={() => {
          setOpens((n) => n + 1);
          setOpen(true);
        }}
        danger
        last
      />
      <BottomSheet visible={open} onClose={close}>
        <DeleteAccountBody
          key={opens}
          charges={storeMayCharge(access, now)}
          deleting={deleting}
          onDelete={(password) =>
            remove(password, () => {
              setOpen(false);
              toast.show({ type: "success", message: t("deleteAccount.done") });
            })
          }
          onCancel={close}
        />
      </BottomSheet>
    </Card>
  );
}
