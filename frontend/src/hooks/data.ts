import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api";
export function useAction<T, V = void>(
  fn: (variables: V) => Promise<T>,
  message = "Changes saved",
  onSuccess?: (data: T) => void,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (data) => {
      await client.invalidateQueries();
      toast.success(message);
      onSuccess?.(data);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}
