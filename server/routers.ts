import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { ONE_YEAR_MS } from "../shared/const";
import { getSessionCookieName, getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import * as driverAuth from "./auth/driverAuth";
import * as mpService from "./mercadopago/service";

const activeDriverProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  if (ctx.user.isBlocked) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Sua conta está bloqueada. Entre em contato com o suporte do Rápido Cash.",
    });
  }
  return next({ ctx });
});

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query((opts) => opts.ctx.user),

    registerWhatsapp: publicProcedure
      .input(
        z.object({
          name: z.string().min(2).max(120),
          whatsapp: z.string().min(10).max(32),
          password: z.string().min(6).max(128),
          appVersion: z.string().max(32).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const result = await driverAuth.registerDriverWithWhatsapp(input);
        const cookieOptions = getSessionCookieOptions(ctx.req);
        ctx.res.cookie(getSessionCookieName(ctx.req), result.sessionToken, {
          ...cookieOptions,
          maxAge: ONE_YEAR_MS,
        });
        return result;
      }),

    loginWhatsapp: publicProcedure
      .input(
        z.object({
          whatsapp: z.string().min(10).max(32),
          password: z.string().min(1).max(128),
          appVersion: z.string().max(32).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const result = await driverAuth.loginDriverWithWhatsapp(input);
        const cookieOptions = getSessionCookieOptions(ctx.req);
        ctx.res.cookie(getSessionCookieName(ctx.req), result.sessionToken, {
          ...cookieOptions,
          maxAge: ONE_YEAR_MS,
        });
        return result;
      }),

    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(getSessionCookieName(ctx.req), {
        ...cookieOptions,
        maxAge: -1,
      });
      return {
        success: true,
      } as const;
    }),
  }),

  driver: router({
    publicConfig: publicProcedure.query(async () => ({
      pixFeeCents: await mpService.getPlatformPixFeeCents(),
    })),

    dashboard: activeDriverProcedure.query(({ ctx }) =>
      mpService.getDriverDashboard(ctx.user.id),
    ),

    reportDevice: activeDriverProcedure
      .input(
        z.object({
          appVersion: z.string().max(32).nullable().optional(),
          expoPushToken: z.string().max(255).nullable().optional(),
          whatsapp: z.string().max(32).nullable().optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        driverAuth.reportDriverDevice({
          userId: ctx.user.id,
          appVersion: input.appVersion ?? null,
          expoPushToken: input.expoPushToken ?? null,
          whatsapp: input.whatsapp ?? null,
        }),
      ),

    updateSettings: activeDriverProcedure
      .input(
        z.object({
          enabledApps: z.record(z.string(), z.boolean()).optional(),
          dailyGoalCents: z.number().int().min(100).max(100_000_000).nullable().optional(),
        }),
      )
      .mutation(({ ctx, input }) => mpService.updateDriverSettings(ctx.user.id, input)),

    recordCashCharge: activeDriverProcedure
      .input(
        z.object({
          amountCents: z.number().int().min(1).max(100_000_000),
          appName: z.string().max(64).nullable().optional(),
          sourcePackage: z.string().max(160).nullable().optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        mpService.recordCashCharge({
          userId: ctx.user.id,
          amountCents: input.amountCents,
          appName: input.appName ?? null,
          sourcePackage: input.sourcePackage ?? null,
        }),
      ),
  }),

  mercadopago: router({
    status: activeDriverProcedure.query(({ ctx }) =>
      mpService.getMercadoPagoStatus(ctx.user.id),
    ),

    startOAuth: activeDriverProcedure
      .input(
        z.object({
          platform: z.enum(["native", "web"]),
          returnOrigin: z.string().max(512).optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        mpService.startOAuthForUser({
          userId: ctx.user.id,
          platform: input.platform,
          returnOrigin: input.returnOrigin,
        }),
      ),

    disconnect: activeDriverProcedure.mutation(({ ctx }) =>
      mpService.disconnectMercadoPago(ctx.user.id),
    ),

    updateExternalPosId: activeDriverProcedure
      .input(z.object({ externalPosId: z.string().min(2).max(40) }))
      .mutation(({ ctx, input }) =>
        mpService.updateExternalPosId(ctx.user.id, input.externalPosId),
      ),

    createPixCharge: activeDriverProcedure
      .input(
        z.object({
          amountCents: z.number().int().min(1).max(100_000_000),
          appName: z.string().max(64).nullable().optional(),
          sourcePackage: z.string().max(160).nullable().optional(),
          splitPart: z.number().int().min(1).max(2).nullable().optional(),
          splitGroupId: z.string().max(64).nullable().optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        mpService.createPixCharge({
          userId: ctx.user.id,
          amountCents: input.amountCents,
          appName: input.appName ?? null,
          sourcePackage: input.sourcePackage ?? null,
          splitPart: input.splitPart ?? null,
          splitGroupId: input.splitGroupId ?? null,
        }),
      ),

    getChargeStatus: activeDriverProcedure
      .input(
        z.object({
          chargeId: z.string().min(3).max(64),
          forceRefresh: z.boolean().optional(),
        }),
      )
      .query(({ ctx, input }) =>
        mpService.getChargeStatus({
          userId: ctx.user.id,
          chargeId: input.chargeId,
          forceRefresh: input.forceRefresh,
        }),
      ),

    cancelCharge: activeDriverProcedure
      .input(z.object({ chargeId: z.string().min(3).max(64) }))
      .mutation(({ ctx, input }) =>
        mpService.cancelPixCharge({
          userId: ctx.user.id,
          chargeId: input.chargeId,
        }),
      ),
  }),
});

export type AppRouter = typeof appRouter;
